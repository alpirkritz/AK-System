import { describe, it, expect, vi } from 'vitest'
import {
  addDays,
  dedupeRows,
  evaluateCosts,
  evaluateWithContinuity,
  formatMessage,
  parseMoney,
  resolveGcpCostGroupJid,
  GCP_COST_DEFAULT_GROUP_JID,
  rowsFromPages,
  runGcpCostWatch,
  type CostRow,
  type NotionCostPage,
} from './gcp-cost-watch'

const PROJECT = 'totemic-sunrise-504019-u2'

/**
 * Per-day figures taken from the real Notion export (2026-11-26 → 2026-12-09, ILS).
 * `other` is the rest of the gross cost; DocAI is split out because it appears as a new service on 12-07.
 * Order: [date, vertex, cloudRun, compute, docAi, other, netTotal]
 */
const DAYS: Array<[string, number, number, number, number, number, number]> = [
  ['2026-11-26', 16.94, 40.32, 24.8, 0, 15.1, 1.57],
  ['2026-11-27', 13.56, 39.84, 25.08, 0, 19.9, 6.17],
  ['2026-11-28', 25.4, 45.66, 25.04, 0, 26.5, 11.74],
  ['2026-11-29', 14.26, 45.5, 25.05, 0, 16.1, 1.91],
  ['2026-11-30', 29.12, 50.0, 25.25, 0, 49.1, 34.68],
  ['2026-12-01', 100.5, 107.91, 51.39, 0, 39.9, 22.6],
  ['2026-12-02', 152.84, 108.25, 53.61, 0, 28.4, 7.75],
  ['2026-12-03', 242.92, 123.07, 80.07, 0, 38.7, 10.61],
  ['2026-12-04', 244.36, 136.39, 56.86, 0, 25.8, 0.09],
  ['2026-12-05', 240.2, 140.16, 47.63, 0, 41.2, 12.25],
  ['2026-12-06', 154.91, 108.14, 48.76, 0, 52.3, 19.73],
  ['2026-12-07', 146.72, 113.25, 51.17, 6.58, 32.3, 2.27],
  ['2026-12-08', 214.08, 159.35, 51.66, 24.87, 47.6, 21.18],
]

function rowsThrough(lastDay: string): CostRow[] {
  const rows: CostRow[] = []
  for (const [date, vertex, run, compute, docAi, other, netTotal] of DAYS) {
    if (date > lastDay) continue
    const mk = (service: string, gross: number, net = 0): CostRow => ({
      date,
      project: PROJECT,
      service,
      gross,
      net,
      currency: 'ILS',
      lastSynced: `${addDays(date, 1)}T09:06:00Z`,
    })
    rows.push(mk('Vertex AI', vertex), mk('Cloud Run', run), mk('Compute Engine', compute), mk('Other', other, netTotal))
    if (docAi > 0) rows.push(mk('Cloud Document AI API', docAi))
    // ₪0.00 rows must never count as anything
    rows.push(mk('Cloud Logging', 0), mk('BigQuery', 0))
  }
  return rows
}

const evalDay = (day: string, previous = null as Parameters<typeof evaluateCosts>[1]['previous']) =>
  evaluateCosts(rowsThrough(day), { day, previous })

describe('parseMoney', () => {
  it('parses shekel, commas, signs and garbage', () => {
    expect(parseMoney('₪1,234.50')).toBe(1234.5)
    expect(parseMoney('-₪0.00')).toBe(-0)
    expect(parseMoney('-₪4.04')).toBe(-4.04)
    expect(parseMoney(12.3)).toBe(12.3)
    expect(parseMoney('')).toBe(0)
    expect(parseMoney(undefined)).toBe(0)
  })
})

describe('resolveGcpCostGroupJid', () => {
  it('defaults to the configured group and can be overridden by env', () => {
    delete process.env.GCP_COST_WHATSAPP_GROUP_JID
    expect(resolveGcpCostGroupJid()).toBe('120363430098695351@g.us')
    expect(GCP_COST_DEFAULT_GROUP_JID).toBe('120363430098695351@g.us')
    process.env.GCP_COST_WHATSAPP_GROUP_JID = ' 999@g.us '
    expect(resolveGcpCostGroupJid()).toBe('999@g.us')
    delete process.env.GCP_COST_WHATSAPP_GROUP_JID
  })
})

describe('evaluateCosts — spike (backtest on the real export)', () => {
  it('does not evaluate spikes without ≥7 days of history', () => {
    const ev = evalDay('2026-12-02')
    expect(ev.insufficientHistory).toBe(true)
    expect(ev.flags).not.toContain('spike_total')
  })

  it('fires once there is history: 12-03 … 12-06', () => {
    for (const day of ['2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']) {
      const ev = evalDay(day)
      expect(ev.flags, day).toContain('spike_total')
    }
  })

  it('goes quiet on 12-07 once the new level is in the median', () => {
    expect(evalDay('2026-12-07').flags).not.toContain('spike_total')
  })

  it('12-08 (₪498, the highest day) still reads ×1.55 against a 12-day baseline that holds the old low level', () => {
    const ev = evalDay('2026-12-08')
    expect(ev.flags).toContain('spike_total')
    expect(ev.reasons.join('\n')).toMatch(/פי 1\.5/)
  })

  it('names the services that lead the jump', () => {
    const ev = evalDay('2026-12-03')
    const line = ev.reasons.find((r) => r.includes('העלות היומית'))!
    expect(line).toContain('Vertex AI')
    expect(line).toMatch(/פי 4\.0/)
  })
})

describe('evaluateCosts — level shift, new service, net guard', () => {
  it('level shift on 12-08 starts at 1.12', () => {
    const ev = evalDay('2026-12-08')
    expect(ev.flags).toContain('level_shift')
    expect(ev.reasons.join('\n')).toContain('מאז 1.12')
    expect(ev.sinceDate).toBe('2026-12-01')
  })

  it('new service fires for Document AI on 12-07 and never for ₪0.00 rows', () => {
    const ev = evalDay('2026-12-07')
    expect(ev.flags).toContain('new_service')
    expect(ev.reasons[0]).toContain('Cloud Document AI API')
    expect(ev.reasons.join('\n')).not.toContain('BigQuery')
    expect(ev.reasons.join('\n')).not.toContain('Cloud Logging')
  })

  it('a service seen yesterday is no longer new (12-08)', () => {
    expect(evalDay('2026-12-08').flags).not.toContain('new_service')
  })

  it('net guard uses max(yesterday, day before): 12-01 sees the 12-11-30 net of ₪34.7', () => {
    const ev = evalDay('2026-12-01')
    expect(ev.flags).toContain('net_guard')
    expect(ev.reasons.join('\n')).toContain('תשלום אמיתי ₪35')
  })

  it('net guard stays quiet when both days are low', () => {
    expect(evalDay('2026-12-04').flags).not.toContain('net_guard')
  })
})

describe('evaluateCosts — continuity, missing and partial data', () => {
  it('wording becomes "נמשכת מאז" when the previous day was already flagged', () => {
    const ev = evalDay('2026-12-04', { date: '2026-12-03', flags: ['spike_total'], sinceDate: '2026-12-03' })
    expect(ev.reasons.join('\n')).toContain('נמשכת מאז 3.12')
  })

  it('flags a missing day', () => {
    const ev = evaluateCosts(rowsThrough('2026-12-06'), { day: '2026-12-08' })
    expect(ev.missingDay).toBe(true)
    expect(ev.flags).toEqual(['missing_data'])
    expect(formatMessage(ev)).toContain('אין נתונים')
  })

  it('marks the day as preliminary when synced <24h after it ended', () => {
    expect(evalDay('2026-12-08').preliminary).toBe(true)
    const old = rowsThrough('2026-12-08').map((r) => ({ ...r, lastSynced: '2026-12-12T09:00:00Z' }))
    expect(evaluateCosts(old, { day: '2026-12-08' }).preliminary).toBe(false)
  })

  it('sums month-to-date gross and net from the rows, not from DB columns', () => {
    const ev = evalDay('2026-12-03')
    const dec = DAYS.filter(([d]) => d >= '2026-12-01' && d <= '2026-12-03')
    const gross = dec.reduce((a, [, v, r, c, d, o]) => a + v + r + c + d + o, 0)
    expect(ev.mtdGross).toBeCloseTo(gross, 5)
    expect(ev.mtdNet).toBeCloseTo(22.6 + 7.75 + 10.61, 5)
  })
})

describe('formatMessage (WhatsApp layout)', () => {
  it('normal day: bold title, usage / credit / real payment, top 3 services, month to date', () => {
    const ev = evalDay('2026-12-08')
    const lines = formatMessage({ ...ev, reasons: [], preliminary: false }).split('\n')
    expect(lines.slice(0, -1)).toEqual([
      '☁️ *עלויות GCP — אתמול (8.12)*',
      '',
      '💰 *₪498* שימוש כולל',
      '🎁 ₪476 מכוסה בקרדיט',
      '💳 *₪21* תשלום אמיתי',
      '',
      '📊 *הכי יקרים*',
      '• Vertex AI — ₪214',
      '• Cloud Run — ₪159',
      '• Compute Engine — ₪52',
      '',
      '📅 *מתחילת החודש*',
    ])
    expect(lines[lines.length - 1]).toMatch(/^₪[\d,]+ שימוש כולל · ₪\d+ תשלום אמיתי$/)
  })

  it('no longer uses the words ברוטו / נטו', () => {
    const msg = formatMessage(evalDay('2026-12-03'))
    expect(msg).not.toContain('ברוטו')
    expect(msg).not.toContain('נטו')
  })

  it('anomaly day: red header with bullet reasons above the numbers', () => {
    const lines = formatMessage(evalDay('2026-12-03')).split('\n')
    expect(lines[0]).toBe('☁️ *עלויות GCP — אתמול (3.12)*')
    expect(lines[2]).toBe('🔴 *חריגה בעלות*')
    expect(lines[3].startsWith('• ')).toBe(true)
    expect(lines.some((l) => l.startsWith('• ') && l.includes('מהרגיל'))).toBe(true)
  })

  it('at most two reason bullets; thousands separators; no tables', () => {
    const ev = evalDay('2026-12-08')
    const msg = formatMessage(ev)
    expect(ev.reasons.length).toBeLessThanOrEqual(2)
    expect(msg).not.toContain('|')
    expect(msg).toMatch(/₪3,\d{3} שימוש כולל/)
  })

  it('marks preliminary data in italics and says so when history is too short', () => {
    expect(formatMessage(evalDay('2026-12-08'))).toContain('_נתון ראשוני, עשוי להתעדכן_')
    expect(formatMessage(evalDay('2026-11-30'))).toContain('_אין עדיין מספיק היסטוריה לזיהוי חריגות_')
  })

  it('missing day: title plus a single red line', () => {
    const ev = evaluateCosts(rowsThrough('2026-12-06'), { day: '2026-12-08' })
    expect(formatMessage(ev)).toBe('☁️ *עלויות GCP — אתמול (8.12)*\n\n🔴 *אין נתונים לאתמול — הסנכרון ל-Notion לא רץ?*')
  })
})

describe('rows from Notion pages', () => {
  const rt = (t: string) => [{ plain_text: t }]
  const page = (key: string, cost: unknown): NotionCostPage => ({
    id: key,
    properties: {
      Key: { type: 'title', title: rt(key) },
      Date: { type: 'date', date: { start: key.slice(0, 10) } },
      Project: { type: 'select', select: { name: PROJECT } },
      Service: { type: 'select', select: { name: key.split('|')[2] } },
      Cost: { type: 'number', number: cost } as never,
      'Net Cost': { type: 'formula', formula: { type: 'string', string: '₪1,000.50' } },
      Currency: { type: 'select', select: { name: 'ILS' } },
    },
  })

  it('reads columns by name, handles number/formula types, skips rows without date/service', () => {
    const rows = rowsFromPages([
      page('2026-12-08|p|Vertex AI', 214.08),
      { id: 'bad', properties: { Key: { type: 'title', title: rt('junk') } } },
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ date: '2026-12-08', service: 'Vertex AI', gross: 214.08, net: 1000.5 })
  })

  it('dedupes by (date, project, service) keeping the latest-synced', () => {
    const base: CostRow = { date: '2026-12-08', project: 'p', service: 's', gross: 1, net: 0, currency: 'ILS', lastSynced: '2026-12-09T09:00:00Z' }
    const out = dedupeRows([base, { ...base, gross: 5, lastSynced: '2026-12-09T10:00:00Z' }, { ...base, gross: 3, lastSynced: '2026-12-09T08:00:00Z' }])
    expect(out).toHaveLength(1)
    expect(out[0].gross).toBe(5)
  })
})

describe('evaluateWithContinuity (stateless "ongoing since")', () => {
  it('derives the start of an ongoing anomaly from the rows alone', () => {
    const ev = evaluateWithContinuity(rowsThrough('2026-12-04'), '2026-12-04')
    expect(ev.reasons.join('\n')).toContain('נמשכת מאז 3.12')
    expect(ev.sinceDate).toBe('2026-12-03')
  })

  it('does not call a first-day anomaly "ongoing"', () => {
    const ev = evaluateWithContinuity(rowsThrough('2026-12-03'), '2026-12-03')
    expect(ev.reasons.join('\n')).not.toContain('נמשכת')
  })
})

describe('runGcpCostWatch', () => {
  const mk = (opts: { sent?: boolean } = {}) => {
    const notify = vi.fn(async () => {})
    const markSent = vi.fn(async () => {})
    const listRows = vi.fn(async () => rowsThrough('2026-12-08'))
    return {
      notify,
      markSent,
      listRows,
      deps: { listRows, notify, markSent, wasSentToday: async () => opts.sent ?? false, today: () => '2026-12-09' },
    }
  }

  it('reads Notion, evaluates yesterday, sends once and marks sent', async () => {
    const { deps, notify, markSent, listRows } = mk()
    const res = await runGcpCostWatch(deps)
    expect(res.ok).toBe(true)
    expect(res.evaluation?.day).toBe('2026-12-08')
    expect(listRows).toHaveBeenCalledWith('2026-10-24')
    expect(notify).toHaveBeenCalledTimes(1)
    expect(markSent).toHaveBeenCalledTimes(1)
  })

  it('skips when already sent today (unless forced)', async () => {
    const { deps, notify } = mk({ sent: true })
    expect((await runGcpCostWatch(deps)).skipped).toBe('already-sent')
    expect(notify).not.toHaveBeenCalled()
    expect((await runGcpCostWatch(deps, { force: true })).ok).toBe(true)
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('dry run neither sends nor marks', async () => {
    const { deps, notify, markSent } = mk()
    const res = await runGcpCostWatch(deps, { dryRun: true })
    expect(res.dryRun).toBe(true)
    expect(res.message).toContain('עלויות GCP — אתמול')
    expect(notify).not.toHaveBeenCalled()
    expect(markSent).not.toHaveBeenCalled()
  })

  it('does not mark sent when delivery fails, so the next tick retries', async () => {
    const { deps, markSent } = mk()
    deps.notify = vi.fn(async () => {
      throw new Error('push down')
    })
    const res = await runGcpCostWatch(deps)
    expect(res.ok).toBe(false)
    expect(res.error).toContain('push down')
    expect(markSent).not.toHaveBeenCalled()
  })
})
