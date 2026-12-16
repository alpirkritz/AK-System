import { test, expect } from '@playwright/test'
import Database from 'better-sqlite3'
import path from 'node:path'

/** Seeds one person + one upcoming meeting they attend. Unique ids: the e2e DB persists across runs. */
function seed() {
  const db = new Database(path.join(__dirname, '../data/e2e.sqlite'))
  const now = new Date().toISOString()
  const suffix = Date.now()
  const personId = `person_topics_${suffix}`
  const meetingId = `m_topics_${suffix}`
  const nextMeetingId = `m_topics_next_${suffix}`
  db.prepare(`INSERT INTO people (id, name, color, created_at) VALUES (?, ?, '#2dd4bf', ?)`).run(personId, `Topic Person ${suffix}`, now)
  for (const [id, date] of [[meetingId, '9999-12-30'], [nextMeetingId, '9999-12-31']] as const) {
    db.prepare(
      `INSERT INTO meetings (id, title, date, time, source, created_at, updated_at) VALUES (?, ?, ?, '09:00', 'manual', ?, ?)`,
    ).run(id, `Topics ${id}`, date, now, now)
    db.prepare(`INSERT INTO meeting_people (meeting_id, person_id) VALUES (?, ?)`).run(id, personId)
  }
  db.close()
  return { meetingId, nextMeetingId }
}

test.describe('Meeting topics ("לדבר על")', () => {
  test('add, defer to the next meeting, then mark discussed', async ({ page }) => {
    const { meetingId, nextMeetingId } = seed()
    const topic = `topic ${Date.now()}`

    await page.goto(`/meetings/${meetingId}`)
    const block = page.getByTestId('meeting-topics')
    await expect(block).toBeVisible({ timeout: 20000 })

    await block.getByTestId('topic-input').fill(topic)
    await block.getByTestId('topic-add').click()
    const row = block.getByTestId('meeting-topic').filter({ hasText: topic })
    await expect(row).toBeVisible()

    // Defer: it leaves the open list here…
    await row.getByRole('button', { name: 'דחה' }).click()
    await expect(block.getByText('נדחו לפגישה הבאה')).toBeVisible()

    // …and shows up as open on the next meeting with the same person.
    await page.goto(`/meetings/${nextMeetingId}`)
    const nextRow = page.getByTestId('meeting-topics').getByTestId('meeting-topic').filter({ hasText: topic })
    await expect(nextRow).toBeVisible({ timeout: 20000 })

    await nextRow.getByRole('checkbox').check()
    await expect(nextRow).toHaveCount(0)
    await page.getByTestId('meeting-topics').getByRole('button', { name: /טופלו בפגישה/ }).click()
    await expect(page.getByTestId('handled-topic').filter({ hasText: topic })).toBeVisible()
  })

  test('a topic written on a recurring meeting waits for its next occurrence', async ({ page }) => {
    const db = new Database(path.join(__dirname, '../data/e2e.sqlite'))
    const now = new Date().toISOString()
    const suffix = Date.now()
    const title = `Weekly sync ${suffix}`
    const past = `m_rec_past_${suffix}`
    const next = `m_rec_next_${suffix}`
    for (const [id, date] of [[past, '2020-03-01'], [next, '9999-12-29']] as const) {
      db.prepare(
        `INSERT INTO meetings (id, title, date, time, recurring, recurrence_day, source, created_at, updated_at)
         VALUES (?, ?, ?, '09:00', 'weekly', 'sunday', 'manual', ?, ?)`,
      ).run(id, title, date, now, now)
    }
    db.close()
    const topic = `recurring topic ${suffix}`

    // On the meeting that is already over, the topic is parked for the next one…
    await page.goto(`/meetings/${past}`)
    const block = page.getByTestId('meeting-topics')
    await expect(block).toBeVisible({ timeout: 20000 })
    await block.getByTestId('topic-input').fill(topic)
    await block.getByTestId('topic-add').click()
    await expect(block.getByTestId('pending-topics').getByText(topic)).toBeVisible()

    // …and it is on the agenda of the next occurrence, although that meeting had no series yet.
    await page.goto(`/meetings/${next}`)
    await expect(
      page.getByTestId('meeting-topics').getByTestId('meeting-topic').filter({ hasText: topic }),
    ).toBeVisible({ timeout: 20000 })
  })

  test('quick add next to the + finds a person by search and saves the topic', async ({ page }) => {
    const db = new Database(path.join(__dirname, '../data/e2e.sqlite'))
    const now = new Date().toISOString()
    const suffix = Date.now()
    const personId = `person_qa_${suffix}`
    const meetingId = `m_qa_${suffix}`
    const name = `Quicksearch${suffix}`
    db.prepare(`INSERT INTO people (id, name, color, created_at) VALUES (?, ?, '#2dd4bf', ?)`).run(personId, name, now)
    db.prepare(
      `INSERT INTO meetings (id, title, date, time, source, created_at, updated_at) VALUES (?, 'QA 1:1', '9999-12-28', '09:00', 'manual', ?, ?)`,
    ).run(meetingId, now, now)
    db.prepare(`INSERT INTO meeting_people (meeting_id, person_id) VALUES (?, ?)`).run(meetingId, personId)
    db.close()
    const topic = `quick topic ${suffix}`

    await page.goto('/')
    await page.getByTestId('quick-add-topic-fab').click()
    const dialog = page.getByTestId('topic-quick-add')
    await expect(dialog).toBeVisible()

    await dialog.getByTestId('topic-quick-add-body').fill(topic)
    await dialog.getByTestId('topic-search').fill(name)
    await dialog.getByRole('option', { name: new RegExp(name) }).click()
    await expect(dialog.getByTestId('topic-picked')).toContainText(name)
    await dialog.getByTestId('topic-quick-add-save').click()
    await expect(dialog).toHaveCount(0)

    await page.goto(`/meetings/${meetingId}`)
    await expect(
      page.getByTestId('meeting-topics').getByTestId('meeting-topic').filter({ hasText: topic }),
    ).toBeVisible({ timeout: 20000 })
  })
})
