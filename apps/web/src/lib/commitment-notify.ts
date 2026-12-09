import { resolveNotificationChannels } from '@ak-system/api'
import { createNotification } from './notification-store'
import { sendBrowserPush } from './web-push'
import { sendMobilePush } from './mobile-push'

/** Notification type (Settings ▸ התראות) that governs every "new commitments found" notice. */
export const COMMITMENT_NOTIFICATION_TYPE_ID = 'commitment_proposed'

/**
 * The one place a scan tells the owner about newly proposed commitments.
 * `enabled` off → nothing at all (the items still land in /commitments);
 * on → the in-app row; `push` on → also a phone push (default off, to keep noise down).
 */
export async function notifyCommitments(options: { title: string; body: string }): Promise<void> {
  const channels = await resolveNotificationChannels(COMMITMENT_NOTIFICATION_TYPE_ID)
  if (!channels.enabled) return
  const url = '/commitments'
  const notificationId = await createNotification({ ...options, url, type: 'system' })
  if (!channels.push) return
  const body = options.body.length > 140 ? `${options.body.slice(0, 139)}…` : options.body
  try {
    await sendBrowserPush(options.title, body, url, { notificationId })
  } catch (err) {
    console.warn('[commitment-notify] web push failed:', err)
  }
  try {
    await sendMobilePush(options.title, body, url, { notificationId })
  } catch (err) {
    console.warn('[commitment-notify] mobile push failed:', err)
  }
}
