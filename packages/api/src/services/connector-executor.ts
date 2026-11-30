import { withOutlook } from './outlook-api'
import * as mail from './outlook-write'
import { withSlack } from './slack-api'
import { postMessage } from './slack-user-client'
import type { Provider } from './connector-store'
import type { WriteKind } from './connector-write-actions'

/**
 * Execute a CONFIRMED staged action. Only reached from the confirm path after
 * claimForConfirm — never directly from model output.
 */
export async function executeConfirmed(action: {
  provider: Provider
  kind: WriteKind
  payload: unknown
}): Promise<void> {
  const p = action.payload as Record<string, unknown>
  switch (action.kind) {
    case 'sendMail':
      return withOutlook((t) => mail.sendMail(t, p as never))
    case 'replyMail':
      return withOutlook((t) => mail.replyMail(t, String(p.id), p as never))
    case 'forwardMail':
      return withOutlook((t) => mail.forwardMail(t, String(p.id), p as never))
    case 'createEvent':
      return withOutlook(async (t) => {
        await mail.createEvent(t, p as never)
      })
    case 'updateEvent':
      return withOutlook(async (t) => {
        await mail.updateEvent(t, String(p.id), p as never)
      })
    case 'cancelEvent':
      return withOutlook((t) => mail.cancelEvent(t, String(p.id), p as never))
    case 'respondInvite':
      return withOutlook((t) => mail.respondInvite(t, String(p.id), p.response as never, p as never))
    case 'slackSend':
    case 'slackReply':
      return withSlack(async (c) => {
        await postMessage(c, p as never)
      })
    default: {
      const never: never = action.kind
      throw new Error(`unknown write kind ${never}`)
    }
  }
}
