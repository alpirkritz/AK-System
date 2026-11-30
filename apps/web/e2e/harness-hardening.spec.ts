import { test, expect } from '@playwright/test'

// Spec: docs/specs/harness-hardening.md (phase 1) — quiet hours and the daily push ceiling are owner settings.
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
