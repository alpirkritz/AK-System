import { OutlookApiError } from './outlook-client'
import { getValidOutlookBearer, refreshOutlookNow } from './outlook-auth'

/**
 * Run an Outlook REST call with a valid bearer, refreshing once and retrying if
 * the token is rejected mid-flight (401). All read/write callers go through this.
 */
export async function withOutlook<T>(fn: (token: string) => Promise<T>): Promise<T> {
  const token = await getValidOutlookBearer()
  try {
    return await fn(token)
  } catch (err) {
    if (err instanceof OutlookApiError && err.status === 401) {
      const refreshed = await refreshOutlookNow()
      if (refreshed) return await fn(refreshed.token)
    }
    throw err
  }
}
