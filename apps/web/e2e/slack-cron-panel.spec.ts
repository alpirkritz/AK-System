import { test, expect } from '@playwright/test'

test.describe('Slack cron panel', () => {
  test('Settings > Slack: switch the schedule off and on, run now', async ({ page }) => {
    await page.goto('/settings/slack')
    await page.getByRole('button', { name: 'סריקה אוטומטית' }).or(page.getByRole('tab', { name: 'סריקה אוטומטית' })).first().click({ timeout: 45_000 })
    const state = page.getByTestId('slack-cron-state')
    await expect(state).toBeVisible({ timeout: 30_000 })
    const before = (await state.textContent())?.trim()
    await page.getByTestId('slack-cron-toggle').click()
    await expect(state).not.toHaveText(before ?? '')
    await page.getByTestId('slack-cron-toggle').click()
    await expect(state).toHaveText(before ?? '')
    await page.getByTestId('slack-cron-run').click()
    await expect(page.getByTestId('slack-cron-last')).toContainText('ריצה אחרונה')
    await expect(page.getByTestId('slack-cron-last')).not.toContainText('עדיין לא רצה', { timeout: 30_000 })
  })

  test('/agents/manage shows the same panel', async ({ page }) => {
    await page.goto('/agents/manage')
    await expect(page.getByTestId('slack-cron-panel')).toBeVisible({ timeout: 45_000 })
  })
})
