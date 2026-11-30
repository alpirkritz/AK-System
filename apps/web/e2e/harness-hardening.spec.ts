import { test, expect, type Page } from '@playwright/test'
import Database from 'better-sqlite3'
import path from 'node:path'

// Spec: docs/specs/harness-hardening.md.
const dbPath = path.join(__dirname, '../data/e2e.sqlite')

function withDb<T>(fn: (db: Database.Database) => T): T {
  const db = new Database(dbPath)
  try {
    return fn(db)
  } finally {
    db.close()
  }
}

/**
 * A person with five commitments the owner made three months ago and never closed.
 * Five and old on purpose: the e2e database is shared and keeps other specs' rows, and the
 * widget asks for the top of the list — this card has to rank at the top of it.
 */
function seedStaleCommitment(label: string) {
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
  const personId = `p_hh_${stamp}`
  const commitmentId = `c_hh_${stamp}`
  const name = `${label} ${stamp}`
  const now = new Date().toISOString()
  const old = new Date(Date.now() - 95 * 86_400_000).toISOString()
  withDb((db) => {
    db.prepare(`INSERT INTO people (id, name, status, source, created_at) VALUES (?, ?, 'confirmed', 'manual', ?)`).run(personId, name, now)
    const insert = db.prepare(
      `INSERT INTO commitments (id, person_id, owner, content, source, status, created_at, updated_at)
       VALUES (?, ?, 'me', 'לשלוח הצעת מחיר', 'whatsapp_dm', 'accepted', ?, ?)`,
    )
    insert.run(commitmentId, personId, old, old)
    for (let i = 1; i < 5; i++) insert.run(`${commitmentId}_${i}`, personId, old, old)
  })
  return { personId, commitmentId, name }
}

async function runReasoner(page: Page) {
  await page.goto('/settings/harness')
  const button = page.getByTestId('harness-run-now')
  await expect(button).toBeVisible({ timeout: 45_000 })
  // Wait for the server's answer, not for the button: the label is the same before the click and after the run.
  const done = page.waitForResponse((r) => r.url().includes('harness.runReasoner') && r.request().method() === 'POST', { timeout: 90_000 })
  await button.click()
  expect((await done).ok()).toBe(true)
}

/** Open the dashboard with every card showing: the main list holds five and puts the rest behind "עוד N". */
async function openDashboard(page: Page) {
  await page.goto('/')
  await page.waitForLoadState('networkidle', { timeout: 45_000 })
  const more = page.getByTestId('harness-widget').getByRole('button', { name: /^עוד \d+$/ })
  if (await more.count()) await more.click()
}

function cardFor(page: Page, name: string) {
  return page.getByTestId('harness-card').filter({ hasText: name })
}

test.describe('Harness insight card actions', () => {
  test.beforeEach(() => {
    // Other specs leave rows behind; these tests reason about the whole widget.
    withDb((db) => {
      db.prepare(`UPDATE commitments SET status = 'dismissed' WHERE id LIKE 'c_hh_%'`).run()
      db.prepare(`DELETE FROM harness_mutes`).run()
      db.prepare(`UPDATE user_settings SET harness_detector_modes = NULL`).run()
    })
  })

  test('"טיפלתי" closes the commitment, "לא עכשיו" hides the card, "לא רלוונטי" can mute the person', async ({ page }) => {
    const acted = seedStaleCommitment('דנה')
    const snoozed = seedStaleCommitment('יוסי')
    const muted = seedStaleCommitment('מיכל')
    await runReasoner(page)

    await openDashboard(page)
    await expect(cardFor(page, acted.name)).toBeVisible({ timeout: 45_000 })

    // טיפלתי — the checkbox to close the commitment is on by default.
    await cardFor(page, acted.name).getByRole('button', { name: 'טיפלתי' }).click()
    const actPanel = cardFor(page, acted.name).getByTestId('harness-card-panel')
    await expect(actPanel.getByRole('checkbox')).toBeChecked()
    await actPanel.getByRole('button', { name: 'אישור' }).click()
    await expect(cardFor(page, acted.name)).toHaveCount(0)
    // All five commitments on the card are closed as done.
    expect(withDb((db) => db.prepare(`SELECT status, count(*) AS n FROM commitments WHERE person_id = ? GROUP BY status`).all(acted.personId))).toEqual([{ status: 'done', n: 5 }])

    // לא עכשיו — the card sleeps; the commitment is untouched.
    await cardFor(page, snoozed.name).getByRole('button', { name: 'לא עכשיו' }).click()
    await cardFor(page, snoozed.name).getByTestId('harness-card-panel').getByRole('button', { name: '3 ימים' }).click()
    await expect(cardFor(page, snoozed.name)).toHaveCount(0)
    expect(withDb((db) => db.prepare(`SELECT status FROM harness_insights WHERE person_id = ?`).get(snoozed.personId))).toEqual({ status: 'snoozed' })
    expect(withDb((db) => db.prepare(`SELECT status FROM commitments WHERE id = ?`).get(snoozed.commitmentId))).toEqual({ status: 'accepted' })

    // לא רלוונטי + "never about this person".
    await cardFor(page, muted.name).getByRole('button', { name: 'לא רלוונטי' }).click()
    const mutePanel = cardFor(page, muted.name).getByTestId('harness-card-panel')
    await expect(mutePanel).toContainText(`אל תציג שוב על ${muted.name}`)
    await mutePanel.getByRole('checkbox').check()
    await mutePanel.getByRole('button', { name: 'אישור' }).click()
    await expect(cardFor(page, muted.name)).toHaveCount(0)
    expect(withDb((db) => db.prepare(`SELECT kind FROM harness_mutes WHERE entity_node_id = ?`).get(`person:${muted.personId}`))).toEqual({ kind: 'stale_commitment' })

    // The mute is listed in diagnostics and can be removed there.
    await page.goto('/settings/harness')
    const mutes = page.getByTestId('harness-mutes')
    await expect(mutes).toContainText(muted.name, { timeout: 45_000 })
    await mutes.getByRole('button', { name: 'בטל השתקה' }).click()
    await expect(page.getByTestId('harness-mutes')).toHaveCount(0)
  })

  test('diagnostics: switching a kind to shadow hides its cards, and back to live shows them', async ({ page }) => {
    const person = seedStaleCommitment('רונית')
    await runReasoner(page)
    await openDashboard(page)
    await expect(cardFor(page, person.name)).toBeVisible({ timeout: 45_000 })

    await page.goto('/settings/harness')
    const mode = page.locator('[data-testid="harness-kinds"] tr[data-kind="stale_commitment"] select')
    await expect(mode).toHaveValue('live', { timeout: 45_000 })
    await mode.selectOption('shadow')
    await expect(mode).toHaveValue('shadow')
    await expect(page.getByTestId('harness-shadow')).toContainText(person.name)

    await openDashboard(page)
    await expect(cardFor(page, person.name)).toHaveCount(0)

    await page.goto('/settings/harness')
    await mode.selectOption('live')
    await expect(mode).toHaveValue('live')
    await openDashboard(page)
    await expect(cardFor(page, person.name)).toBeVisible({ timeout: 45_000 })
  })

  test('an empty dashboard says so when the harness has not run for hours', async ({ page }) => {
    const old = new Date(Date.now() - 10 * 3_600_000).toISOString()
    withDb((db) => {
      db.prepare(`DELETE FROM harness_insights`).run()
      db.prepare(`DELETE FROM harness_runs`).run()
      db.prepare(
        `INSERT INTO harness_runs (id, trigger, lock, status, started_at, finished_at) VALUES ('hr_e2e_stale', 'cron_hourly', 'reason', 'ok', ?, ?)`,
      ).run(old, old)
    })
    await page.goto('/')
    const notice = page.getByTestId('harness-health-notice')
    await expect(notice).toBeVisible({ timeout: 45_000 })
    await expect(notice).toContainText('התובנות לא התעדכנו זמן רב')
    await expect(notice.getByRole('link', { name: 'אבחון' })).toHaveAttribute('href', '/settings/harness')
    withDb((db) => db.prepare(`DELETE FROM harness_runs WHERE id = 'hr_e2e_stale'`).run())
  })
})

// Specs: harness-sources-and-coverage, harness-new-insights.
test.describe('Harness sources, deep links and shadow verdicts', () => {
  test('a push link opens the dashboard on its card', async ({ page }) => {
    const person = seedStaleCommitment('נועה')
    await runReasoner(page)
    const row = withDb((db) => db.prepare(`SELECT id FROM harness_insights WHERE person_id = ? AND status = 'open'`).get(person.personId)) as { id: string }
    await page.goto(`/?insight=${row.id}`)
    const card = cardFor(page, person.name)
    await expect(card).toBeVisible({ timeout: 45_000 })
    await expect(card).toHaveAttribute('data-focused', 'true')

    // A link to a card that was closed since says so instead of showing nothing.
    withDb((db) => db.prepare(`UPDATE harness_insights SET status = 'acted' WHERE id = ?`).run(row.id))
    await page.goto(`/?insight=${row.id}`)
    await expect(page.getByTestId('harness-focus-closed')).toBeVisible({ timeout: 45_000 })
  })

  test('diagnostics shows a source that stopped syncing', async ({ page }) => {
    const old = new Date(Date.now() - 10 * 86_400_000).toISOString()
    const now = new Date().toISOString()
    const before = withDb((db) => db.prepare(`SELECT harness_source_stamps AS raw FROM user_settings WHERE id = 'default'`).get()) as { raw: string | null } | undefined
    const stamps = JSON.parse(before?.raw ?? '{}')
    stamps.whatsapp = { lastOkAt: old, lastAttemptAt: now, lastError: 'bridge disconnected' }
    stamps.calendar = { lastOkAt: now, lastAttemptAt: now, lastError: null }
    withDb((db) => db.prepare(`UPDATE user_settings SET harness_source_stamps = ? WHERE id = 'default'`).run(JSON.stringify(stamps)))

    await page.goto('/settings/harness')
    const table = page.getByTestId('harness-sources')
    await expect(table.locator('tr[data-source="whatsapp"]')).toHaveAttribute('data-state', 'stale', { timeout: 45_000 })
    await expect(table.locator('tr[data-source="whatsapp"]')).toContainText('bridge disconnected')
    await expect(table.locator('tr[data-source="calendar"]')).toHaveAttribute('data-state', 'ok')
    withDb((db) => db.prepare(`UPDATE user_settings SET harness_source_stamps = ? WHERE id = 'default'`).run(before?.raw ?? null))
  })

  test('a shadow card can be judged, and the kind shows why it cannot go live yet', async ({ page }) => {
    const stamp = Date.now()
    const now = new Date().toISOString()
    withDb((db) => {
      db.prepare(`DELETE FROM harness_insights WHERE kind = 'quote_going_stale'`).run()
      db.prepare(
        `INSERT INTO harness_insights (id, kind, title, body, severity, score, status, mode, tier, dedupe_key, generated_at, last_fired_at, created_at, updated_at)
         VALUES (?, 'quote_going_stale', ?, 'לקוח: 1,000 ₪ · פג בעוד 3 ימים', 'info', 0.35, 'open', 'shadow', 'maintenance', ?, ?, ?, ?, ?)`,
      ).run(`hi_e2e_${stamp}`, `הצעת מחיר ${stamp}`, `quote_e2e_${stamp}`, now, now, now, now)
    })
    await page.goto('/settings/harness')
    const card = page.getByTestId('harness-shadow').locator('div').filter({ hasText: `הצעת מחיר ${stamp}` }).first()
    await expect(card).toBeVisible({ timeout: 45_000 })
    const useful = card.getByRole('button', { name: 'מועיל', exact: true })
    await useful.click()
    await expect(useful).toHaveAttribute('aria-pressed', 'true')
    expect(withDb((db) => db.prepare(`SELECT shadow_verdict AS v FROM harness_insights WHERE id = ?`).get(`hi_e2e_${stamp}`))).toEqual({ v: 'useful' })

    const kindRow = page.locator('[data-testid="harness-kinds"] tr[data-kind="quote_going_stale"]')
    await expect(kindRow.getByTestId('harness-shadow-evidence')).toContainText('נשפטו 1')
    await expect(kindRow.getByTestId('harness-promotion-blocked')).toContainText('עוד לא ניתן להפעיל')
    withDb((db) => db.prepare(`DELETE FROM harness_insights WHERE id = ?`).run(`hi_e2e_${stamp}`))
  })
})

test.describe('Harness quiet hours', () => {
  test('Settings > Notifications: change, save, and find it there after a reload', async ({ page }) => {
    await page.goto('/settings/notifications')
    const panel = page.getByTestId('harness-quiet-hours')
    await expect(panel).toBeVisible({ timeout: 45_000 })

    const start = panel.locator('input[type="time"]').first()
    const dailyMax = panel.locator('input[type="number"]')
    const save = panel.getByRole('button', { name: 'שמירה' })
    const originalStart = await start.inputValue()
    const originalMax = await dailyMax.inputValue()

    // Nothing changed yet: there is nothing to save.
    await expect(save).toBeDisabled()

    await start.fill('23:15')
    await dailyMax.fill('2')
    await save.click()
    await expect(page.getByRole('status')).toContainText('שעות השקט נשמרו')

    await page.reload()
    await expect(panel.locator('input[type="time"]').first()).toHaveValue('23:15', { timeout: 45_000 })
    await expect(panel.locator('input[type="number"]')).toHaveValue('2')

    // Leave the shared e2e database as it was found.
    await panel.locator('input[type="time"]').first().fill(originalStart)
    await panel.locator('input[type="number"]').fill(originalMax)
    await panel.getByRole('button', { name: 'שמירה' }).click()
    await expect(page.getByRole('status')).toContainText('שעות השקט נשמרו')
  })

  test('refuses a daily ceiling outside 0–20', async ({ page }) => {
    await page.goto('/settings/notifications')
    const panel = page.getByTestId('harness-quiet-hours')
    await expect(panel).toBeVisible({ timeout: 45_000 })
    await panel.locator('input[type="number"]').fill('99')
    await expect(panel.getByRole('button', { name: 'שמירה' })).toBeDisabled()
  })
})
