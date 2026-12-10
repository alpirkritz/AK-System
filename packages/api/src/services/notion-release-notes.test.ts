import { describe, it, expect, beforeEach, vi } from 'vitest'
import { getDb, notionReleaseSeen } from '@ak-system/database'
import { eq } from 'drizzle-orm'
import {
  composeMonitoringMessage,
  composeReleaseMessage,
  monitoringTypeIdForEnv,
  releaseNotesTypeIdForEnv,
  releaseEnv,
  renderBlocks,
  runReleaseNotesListener,
  RELEASE_NOTES_MAX_ATTEMPTS,
  type ReleasePage,
} from './notion-release-notes'

const rt = (t: string) => [{ plain_text: t }]

function page(id: string, name: string, created = '2026-11-08T10:00:00.000Z'): ReleasePage {
  return {
    id,
    createdTime: created,
    url: `https://notion.so/${id}`,
    properties: {
      Name: { type: 'title', title: rt(name) },
      Date: { type: 'date', date: { start: '2026-11-08' } },
      Commit: { type: 'url', url: 'https://github.com/x/y/commit/abc' },
      Run: { type: 'url', url: 'https://github.com/x/y/actions/runs/1' },
      Services: { type: 'rich_text', rich_text: rt('api, web') },
      'Schema changes': { type: 'checkbox', checkbox: true },
    },
  }
}

function makeDeps(pages: ReleasePage[], opts: { whatsapp?: boolean; sendOk?: boolean } = {}) {
  const send = vi.fn(async () => (opts.sendOk === false ? { ok: false, error: 'bridge down' } : { ok: true }))
  const state = { pages }
  return {
    state,
    send,
    deps: {
      listPages: async () => state.pages,
      fetchBody: async () => 'גוף ההודעה',
      send,
      channels: async () => ({ enabled: true, whatsapp: opts.whatsapp ?? true }),
      now: () => new Date('2026-11-08T12:00:00.000Z'),
    },
  }
}

describe('notion release notes listener', () => {
  beforeEach(async () => {
    await getDb().delete(notionReleaseSeen)
  })

  it('composes a Hebrew message with every populated field and the body', () => {
    const msg = composeReleaseMessage(page('p1', 'Deploy 42'), '*שינויים*\n• תיקון')
    expect(msg).toContain('*🚀 Release notes — Deploy 42*')
    expect(msg).toContain('📅 08/11/2026')
    expect(msg).toContain('שירותים: api, web')
    expect(msg).toContain('שינויי סכמה: כן')
    expect(msg).toContain('Commit: https://github.com/x/y/commit/abc')
    expect(msg).toContain('Run: https://github.com/x/y/actions/runs/1')
    expect(msg).toContain('• תיקון')
    expect(msg).toContain('https://notion.so/p1')
  })

  it('highlights the environment right under the title, colored by where it shipped', () => {
    const withEnv = (env: string): ReleasePage => {
      const p = page('e1', 'Deploy 7')
      p.properties.Env = { type: 'select', select: { name: env } }
      return p
    }
    const prod = composeReleaseMessage(withEnv('Prod'), '')
    const lines = prod.split('\n')
    expect(lines[1]).toBe('🔴 *סביבה: PROD* 🔴')
    expect(prod).not.toContain('• Env:')
    expect(composeReleaseMessage(withEnv('Dev'), '').split('\n')[1]).toBe('🟢 *סביבה: DEV* 🟢')
    expect(releaseEnv(withEnv('Staging'))).toMatchObject({ label: 'STAGING', emoji: '🟡' })
    expect(releaseEnv(withEnv('Sandbox'))).toMatchObject({ label: 'SANDBOX', emoji: '⚪' })
  })

  it('has no environment line when the Env column is empty', () => {
    expect(releaseEnv(page('n1', 'x'))).toBeNull()
    expect(composeReleaseMessage(page('n1', 'x'), '')).not.toContain('סביבה')
  })

  it('renders blocks as WhatsApp text', () => {
    const b = (type: string, text: string, extra: Record<string, unknown> = {}) => ({
      block: { id: type, type, [type]: { rich_text: rt(text), ...extra } },
      depth: 0,
    })
    const out = renderBlocks([b('heading_2', 'חדש'), b('bulleted_list_item', 'א'), b('numbered_list_item', 'ב'), b('to_do', 'ג', { checked: true })])
    expect(out).toBe('*חדש*\n• א\n1. ב\n☑ ג')
  })

  it('first run baselines existing records without sending', async () => {
    const { deps, send } = makeDeps([page('a', 'old1'), page('b', 'old2')])
    const res = await runReleaseNotesListener(deps)
    expect(res.baselined).toBe(2)
    expect(res.announcements).toEqual([])
    expect(send).not.toHaveBeenCalled()
  })

  it('baselines even when the database is empty, so the next record is announced', async () => {
    const { deps, send, state } = makeDeps([])
    await runReleaseNotesListener(deps)
    state.pages = [page('new', 'Deploy 1')]
    const res = await runReleaseNotesListener(deps)
    expect(res.announcements).toHaveLength(1)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('announces a new record exactly once', async () => {
    const { deps, send, state } = makeDeps([page('a', 'old')])
    await runReleaseNotesListener(deps)
    state.pages = [page('a', 'old'), page('b', 'Deploy 2')]
    const first = await runReleaseNotesListener(deps)
    const second = await runReleaseNotesListener(deps)
    expect(first.announcements.map((a) => a.status)).toEqual(['sent'])
    expect(second.announcements).toEqual([])
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('draft mode never calls the bridge and is not re-sent after enabling', async () => {
    const draft = makeDeps([page('a', 'old')], { whatsapp: false })
    await runReleaseNotesListener(draft.deps)
    draft.state.pages = [page('a', 'old'), page('b', 'Deploy 2')]
    const res = await runReleaseNotesListener(draft.deps)
    expect(res.announcements[0].status).toBe('drafted')
    expect(draft.send).not.toHaveBeenCalled()

    const live = makeDeps(draft.state.pages, { whatsapp: true })
    const after = await runReleaseNotesListener(live.deps)
    expect(after.announcements).toEqual([])
    expect(live.send).not.toHaveBeenCalled()
  })

  it('keeps a failed send pending, retries, then marks failed after max attempts', async () => {
    const { deps, send, state } = makeDeps([], { sendOk: false })
    await runReleaseNotesListener(deps)
    state.pages = [page('b', 'Deploy 2')]
    for (let i = 0; i < RELEASE_NOTES_MAX_ATTEMPTS; i++) await runReleaseNotesListener(deps)
    const row = (await getDb().select().from(notionReleaseSeen).where(eq(notionReleaseSeen.pageId, 'b')))[0]
    expect(row.status).toBe('failed')
    expect(row.attempts).toBe(RELEASE_NOTES_MAX_ATTEMPTS)
    expect(send).toHaveBeenCalledTimes(RELEASE_NOTES_MAX_ATTEMPTS)
    await runReleaseNotesListener(deps)
    expect(send).toHaveBeenCalledTimes(RELEASE_NOTES_MAX_ATTEMPTS)
  })

  it('a retry after a transient failure sends once and marks sent', async () => {
    const { deps, send, state } = makeDeps([])
    await runReleaseNotesListener(deps)
    state.pages = [page('b', 'Deploy 2')]
    send.mockResolvedValueOnce({ ok: false, error: 'down' })
    const first = await runReleaseNotesListener(deps)
    const second = await runReleaseNotesListener(deps)
    expect(first.announcements[0].status).toBe('pending')
    expect(second.announcements[0].status).toBe('sent')
  })

  it('reports a Notion failure without touching state', async () => {
    const { deps } = makeDeps([])
    const res = await runReleaseNotesListener({ ...deps, listPages: async () => { throw new Error('Notion 404') } })
    expect(res.ok).toBe(false)
    expect(res.error).toContain('Notion 404')
  })
})

describe('notion monitoring listener', () => {
  const MARKER = '__baseline__:monitoring'

  function alert(id: string, name: string, env: string | null, extra: ReleasePage['properties'] = {}): ReleasePage {
    return {
      id,
      createdTime: '2026-12-09T08:00:00.000Z',
      url: `https://notion.so/${id}`,
      properties: {
        Name: { type: 'title', title: rt(name) },
        Date: { type: 'date', date: { start: '2026-12-09' } },
        Services: { type: 'rich_text', rich_text: rt('api') },
        'Schema changes': { type: 'checkbox', checkbox: false },
        Env: { type: 'select', select: env ? { name: env } : null },
        ...extra,
      },
    }
  }

  function monitoringDeps(pages: ReleasePage[], opts: { whatsapp?: boolean; sendOk?: boolean } = {}) {
    const send = vi.fn(async () => (opts.sendOk === false ? { ok: false, error: 'bridge down' } : { ok: true }))
    const state = { pages }
    return {
      state,
      send,
      deps: {
        listPages: async () => state.pages,
        fetchBody: async () => 'פירוט ההתראה',
        send,
        compose: composeMonitoringMessage,
        baselineMarkerId: MARKER,
        channels: async () => ({ enabled: true, whatsapp: opts.whatsapp ?? true }),
        now: () => new Date('2026-12-09T12:00:00.000Z'),
      },
    }
  }

  beforeEach(async () => {
    await getDb().delete(notionReleaseSeen)
  })

  it('header shows 🔴 PROD / 🟢 DEV from the Env column', () => {
    expect(composeMonitoringMessage(alert('p', 'CPU high', 'Prod'), '')).toContain('*🔴 התראת Monitoring · PROD*')
    expect(composeMonitoringMessage(alert('d', 'CPU high', 'Dev'), '')).toContain('*🟢 התראת Monitoring · DEV*')
  })

  it('falls back to a neutral header when Env is empty or missing, and never drops the message', () => {
    const empty = composeMonitoringMessage(alert('n', 'Disk full', null), '')
    expect(empty).toContain('*🚨 התראת Monitoring*')
    expect(empty).toContain('*Disk full*')
    const noEnv = alert('m', 'Disk full', null)
    delete noEnv.properties.Env
    expect(composeMonitoringMessage(noEnv, '')).toContain('*🚨 התראת Monitoring*')
  })

  it('renders other populated properties and body, but not Env twice', () => {
    const msg = composeMonitoringMessage(
      alert('x', 'DB down', 'Prod', { 'Schema changes': { type: 'checkbox', checkbox: true } }),
      '*פרטים*\n• שירות לא מגיב',
    )
    expect(msg).toContain('📅 09/12/2026')
    expect(msg).toContain('🧩 *שירות:* api')
    expect(msg).toContain('▫️ *Schema changes:* כן')
    expect(msg).not.toContain('Env')
    expect(msg).toContain('• שירות לא מגיב')
    expect(msg).toContain('https://notion.so/x')
  })

  describe('stuck-run layout', () => {
    const stuckBody = [
      '*ריצה תקועה*',
      '• משתמש: — <—>',
      '• מזהה משתמש: zitadel-admin@zitadel.console.daz.guru',
      '• ארגון: 375759112622914153',
      '• מגרש: תל אביב · גוש 6106 · חלקה 87',
      '• traceId: trace_9a91c3a737744eb2',
      '• סוג ריצה: fetch_documents · fetch_documents',
      '• שלב אחרון: ingesting_document',
      '• שניות בלי התקדמות: 1161',
      '• הודעה: מעבד: מסמך.pdf (133/395)',
    ].join('\n')
    const stuck = () =>
      alert('s', 'ריצה תקועה · zitadel-admin@zitadel.console.daz.guru · תל אביב גוש 6106 חלקה 87', 'Prod', {
        Services: { type: 'rich_text', rich_text: rt('stuck-run') },
      })

    it('groups where / who / what with a summary line, and omits empty values', () => {
      const msg = composeMonitoringMessage(stuck(), stuckBody)
      expect(msg).toContain('⚠️ *ריצה תקועה* — 1,161 שניות (כ-19 דק׳) בלי התקדמות')
      expect(msg).toContain('📍 *מגרש:* תל אביב · גוש 6106 · חלקה 87')
      expect(msg).toContain('👤 *משתמש:* zitadel-admin@zitadel.console.daz.guru')
      expect(msg).toContain('🏢 *ארגון:* 375759112622914153')
      expect(msg).toContain('🧩 *שירות:* stuck-run')
      expect(msg).toContain('⚙️ *ריצה:* fetch_documents\n')
      expect(msg).toContain('🔹 *שלב אחרון:* ingesting_document')
      expect(msg).toContain('💬 *הודעה:* מעבד: מסמך.pdf (133/395)')
      expect(msg).toContain('🔎 *trace:* trace_9a91c3a737744eb2')
      expect(msg).not.toContain('<—>')
      expect(msg).not.toContain('•')
      // title is derived from the structured fields, so it is not repeated
      expect(msg).not.toContain('🔖')
      expect(msg.endsWith('📄 https://notion.so/s')).toBe(true)
    })

    it('shows name and id together when both exist; never drops unknown fields or free text', () => {
      const msg = composeMonitoringMessage(
        stuck(),
        `${stuckBody}\n• מחשב: srv-1\nטקסט חופשי`,
      )
      expect(msg).not.toContain('(zitadel')
      const named = composeMonitoringMessage(stuck(), `${stuckBody}\n• משתמש: Dana`)
      expect(named).toContain('👤 *משתמש:* Dana (zitadel-admin@zitadel.console.daz.guru)')
      expect(msg).toContain('▫️ *מחשב:* srv-1')
      expect(msg).toContain('טקסט חופשי')
    })

    it('unstructured alerts keep the page title as the summary', () => {
      const msg = composeMonitoringMessage(
        alert('w', 'Workers ירדו · daz-worker-fetch · 2→1', 'Prod'),
        'מאגר daz-worker-fetch ירד מ-2 ל-1 instances.',
      )
      expect(msg).toContain('⚠️ *Workers ירדו · daz-worker-fetch · 2→1*')
      expect(msg).toContain('מאגר daz-worker-fetch ירד מ-2 ל-1 instances.')
    })
  })

  it('has its own baseline: monitoring baselines even after release notes already did', async () => {
    const rel = makeDeps([page('r1', 'old release')])
    await runReleaseNotesListener(rel.deps)

    const mon = monitoringDeps([alert('a1', 'old alert', 'Prod')])
    const first = await runReleaseNotesListener(mon.deps)
    expect(first.baselined).toBe(1)
    expect(mon.send).not.toHaveBeenCalled()

    mon.state.pages = [alert('a1', 'old alert', 'Prod'), alert('a2', 'new alert', 'Dev')]
    const second = await runReleaseNotesListener(mon.deps)
    expect(second.announcements.map((a) => a.status)).toEqual(['sent'])
    expect(second.announcements[0].message).toContain('התראת Monitoring · DEV')
    expect(mon.send).toHaveBeenCalledTimes(1)
    const third = await runReleaseNotesListener(mon.deps)
    expect(third.announcements).toEqual([])

    // the release-notes source is untouched by monitoring rows
    const rows = await getDb().select().from(notionReleaseSeen)
    expect(rows.map((r) => r.pageId)).toEqual(expect.arrayContaining(['__baseline__', MARKER]))
  })

  it('picks the notification type (channel settings) from Env: DEV → dev, everything else → prod', () => {
    expect(monitoringTypeIdForEnv(releaseEnv(alert('a', 'x', 'Dev')))).toBe('notion_monitoring_dev')
    expect(monitoringTypeIdForEnv(releaseEnv(alert('b', 'x', 'Prod')))).toBe('notion_monitoring_prod')
    expect(monitoringTypeIdForEnv(releaseEnv(alert('c', 'x', 'Staging')))).toBe('notion_monitoring_prod')
    expect(monitoringTypeIdForEnv(releaseEnv(alert('d', 'x', null)))).toBe('notion_monitoring_prod')
  })

  it('release notes pick their type from Env too: DEV → dev, everything else keeps the original id', () => {
    expect(releaseNotesTypeIdForEnv(releaseEnv(alert('a', 'x', 'Dev')))).toBe('notion_release_notes_dev')
    expect(releaseNotesTypeIdForEnv(releaseEnv(alert('b', 'x', 'Prod')))).toBe('notion_release_notes')
    expect(releaseNotesTypeIdForEnv(releaseEnv(alert('c', 'x', null)))).toBe('notion_release_notes')
  })

  it('applies channel settings per page: a DEV alert can be WhatsApp-off while PROD is on', async () => {
    const m = monitoringDeps([])
    const channels = vi.fn(async (p: ReleasePage) =>
      monitoringTypeIdForEnv(releaseEnv(p)) === 'notion_monitoring_dev'
        ? { enabled: true, whatsapp: false }
        : { enabled: true, whatsapp: true },
    )
    const deps = { ...m.deps, channels }
    await runReleaseNotesListener(deps)
    m.state.pages = [alert('d1', 'dev one', 'Dev'), alert('p1', 'prod one', 'Prod')]
    const res = await runReleaseNotesListener(deps)
    const by = Object.fromEntries(res.announcements.map((a) => [a.pageId, a.status]))
    expect(by).toEqual({ d1: 'drafted', p1: 'sent' })
    expect(m.send).toHaveBeenCalledTimes(1)
  })

  it('a type switched off in Settings leaves its pages untouched until re-enabled', async () => {
    const m = monitoringDeps([])
    let devEnabled = false
    const deps = {
      ...m.deps,
      channels: async (p: ReleasePage) =>
        monitoringTypeIdForEnv(releaseEnv(p)) === 'notion_monitoring_dev'
          ? { enabled: devEnabled, whatsapp: true }
          : { enabled: true, whatsapp: true },
    }
    await runReleaseNotesListener(deps)
    m.state.pages = [alert('d1', 'dev one', 'Dev')]
    expect((await runReleaseNotesListener(deps)).announcements).toEqual([])
    devEnabled = true
    expect((await runReleaseNotesListener(deps)).announcements.map((a) => a.status)).toEqual(['sent'])
  })

  it('draft mode never calls the bridge; failures retry then mark failed', async () => {
    const draft = monitoringDeps([], { whatsapp: false })
    await runReleaseNotesListener(draft.deps)
    draft.state.pages = [alert('a', 'x', 'Prod')]
    const res = await runReleaseNotesListener(draft.deps)
    expect(res.announcements[0].status).toBe('drafted')
    expect(draft.send).not.toHaveBeenCalled()

    await getDb().delete(notionReleaseSeen)
    const bad = monitoringDeps([], { sendOk: false })
    await runReleaseNotesListener(bad.deps)
    bad.state.pages = [alert('b', 'y', 'Prod')]
    for (let i = 0; i < RELEASE_NOTES_MAX_ATTEMPTS; i++) await runReleaseNotesListener(bad.deps)
    const row = (await getDb().select().from(notionReleaseSeen).where(eq(notionReleaseSeen.pageId, 'b')))[0]
    expect(row.status).toBe('failed')
    expect(bad.send).toHaveBeenCalledTimes(RELEASE_NOTES_MAX_ATTEMPTS)
  })
})
