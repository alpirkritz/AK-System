import { getState, setStatus } from './connector-store'
import { extractSlackCreds, type SlackCreds } from './slack-token'
import { SlackApiError } from './slack-user-client'

export class SlackAuthError extends Error {
  constructor(
    message: string,
    public needsLogin = false,
  ) {
    super(message)
    this.name = 'SlackAuthError'
  }
}

export async function getSlackCreds(): Promise<SlackCreds> {
  const state = await getState('slack')
  if (!state) throw new SlackAuthError('Slack is not connected', true)
  const creds = extractSlackCreds(state)
  if (!creds) throw new SlackAuthError('No Slack web session in stored state', true)
  return creds
}

const AUTH_FAILURES = /not_authed|invalid_auth|token_revoked|account_inactive|token_expired/

/** Run a Slack call; if the session is no longer valid, flag needs_login. */
export async function withSlack<T>(fn: (creds: SlackCreds) => Promise<T>): Promise<T> {
  const creds = await getSlackCreds()
  try {
    return await fn(creds)
  } catch (err) {
    if (err instanceof SlackApiError && AUTH_FAILURES.test(err.slackError)) {
      await setStatus('slack', 'needs_login', err.slackError)
    }
    throw err
  }
}
