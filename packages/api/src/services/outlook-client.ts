/**
 * Thin client over the Outlook REST v2.0 data plane (outlook.office.com/api/v2.0),
 * riding the captured bearer. All times requested in Israel time. Read path here;
 * write helpers live alongside in outlook-write.ts.
 */

const BASE = 'https://outlook.office.com/api/v2.0'
const ISRAEL_TZ = 'outlook.timezone="Israel Standard Time"'

export class OutlookApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
    this.name = 'OutlookApiError'
  }
}

export async function callOutlook<T>(
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await fetch(path.startsWith('http') ? path : BASE + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      Prefer: ISRAEL_TZ,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  })
  if (!res.ok) {
    throw new OutlookApiError(res.status, `Outlook ${init.method ?? 'GET'} ${path} -> ${res.status}`)
  }
  if (res.status === 204 || res.status === 202) return undefined as T
  return (await res.json()) as T
}

export interface MailMessage {
  Id: string
  Subject: string
  ReceivedDateTime: string
  IsRead: boolean
  From?: { EmailAddress?: { Name?: string; Address?: string } }
  BodyPreview?: string
}

export interface CalEvent {
  Id: string
  Subject: string
  Start: { DateTime: string; TimeZone: string }
  End: { DateTime: string; TimeZone: string }
  IsAllDay?: boolean
  Location?: { DisplayName?: string }
  Organizer?: { EmailAddress?: { Name?: string; Address?: string } }
  ResponseStatus?: { Response?: string }
  WebLink?: string
}

export async function getMe(token: string): Promise<{ EmailAddress: string; DisplayName: string }> {
  return callOutlook(token, '/me')
}

const MAIL_SELECT = 'Subject,ReceivedDateTime,IsRead,From,BodyPreview'

export async function searchMail(
  token: string,
  opts: { query?: string; top?: number } = {},
): Promise<MailMessage[]> {
  const params = new URLSearchParams({ $top: String(opts.top ?? 15), $select: MAIL_SELECT })
  // $search and $orderby cannot be combined on Outlook REST.
  if (opts.query) params.set('$search', `"${opts.query}"`)
  else params.set('$orderby', 'ReceivedDateTime desc')
  const res = await callOutlook<{ value: MailMessage[] }>(token, `/me/messages?${params.toString()}`)
  return res.value
}

export async function getMail(token: string, id: string): Promise<MailMessage & { Body?: { ContentType: string; Content: string } }> {
  return callOutlook(token, `/me/messages/${encodeURIComponent(id)}`)
}

const CAL_SELECT = 'Subject,Start,End,IsAllDay,Location,Organizer,ResponseStatus,WebLink'

/** Calendar view for a window, following @odata.nextLink paging. */
export async function listCalendar(
  token: string,
  opts: { start: string; end: string; top?: number },
): Promise<CalEvent[]> {
  const params = new URLSearchParams({
    startDateTime: opts.start,
    endDateTime: opts.end,
    $top: String(opts.top ?? 50),
    $select: CAL_SELECT,
    $orderby: 'Start/DateTime',
  })
  let path: string | null = `/me/calendarview?${params.toString()}`
  const out: CalEvent[] = []
  let guard = 0
  while (path && guard++ < 200) {
    const res: { value: CalEvent[]; '@odata.nextLink'?: string } = await callOutlook(token, path)
    out.push(...res.value)
    const next = res['@odata.nextLink']
    path = next ?? null
  }
  return out
}
