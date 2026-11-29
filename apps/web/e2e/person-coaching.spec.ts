import { test, expect } from '@playwright/test'
import Database from 'better-sqlite3'
import path from 'node:path'

const dbPath = path.join(__dirname, '../data/e2e.sqlite')

function seedPerson(conversations: number) {
  const db = new Database(dbPath)
  const now = new Date().toISOString()
  const stamp = Date.now()
  const personId = `p_coach_${stamp}`
  db.prepare(`INSERT INTO people (id, name, status, source, created_at) VALUES (?, ?, 'confirmed', 'manual', ?)`).run(
    personId,
    `אדם אימון ${stamp}`,
    now,
  )
  for (let i = 0; i < conversations; i++) {
    const at = new Date(Date.now() - (i + 1) * 86_400_000).toISOString()
    const meetingId = `m_coach_${stamp}_${i}`
    db.prepare(`INSERT INTO meetings (id, title, date, time, created_at, updated_at) VALUES (?, ?, ?, '10:00', ?, ?)`).run(
      meetingId,
      `1:1 ${i}`,
      at.slice(0, 10),
      now,
      now,
    )
    db.prepare(`INSERT INTO meeting_people (meeting_id, person_id) VALUES (?, ?)`).run(meetingId, personId)
    db.prepare(
      `INSERT INTO meeting_analyses (id, meeting_id, source, transcript_text, score, improve_tags, person_tags, tags_version, status, created_at, updated_at)
       VALUES (?, ?, 'voice', ?, 7, '["no_closure"]', '[]', 1, 'completed', ?, ?)`,
    ).run(`a_coach_${stamp}_${i}`, meetingId, 'מילה '.repeat(400), at, at)
  }
  db.close()
  return { personId }
}

test.describe('Person coaching section', () => {
  test('shows the n/3 counter when there is too little data', async ({ page }) => {
    const { personId } = seedPerson(1)
    await page.goto(`/people?person=${personId}`)
    await expect(page.getByRole('tablist', { name: 'תצוגות' })).toBeVisible({ timeout: 45_000 })
    await expect(page.getByTestId('person-coaching-insufficient')).toContainText('1/3')
  })

  test('shows tag counts per world with three conversations and can be muted', async ({ page }) => {
    const { personId } = seedPerson(3)
    await page.goto(`/people?person=${personId}`)
    await expect(page.getByRole('tablist', { name: 'תצוגות' })).toBeVisible({ timeout: 45_000 })
    await expect(page.getByTestId('person-coaching-group').first()).toContainText('השיחה נסגרה בלי סיכום והחלטה · 3')
    await page.getByTestId('person-coaching-toggle').click()
    await expect(page.getByTestId('person-coaching-muted')).toBeVisible()
  })
})
