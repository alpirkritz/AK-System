import express, { type NextFunction, type Request, type Response } from 'express'
import QRCode from 'qrcode'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config, isAllowedGroupJid, isSelfChatJid } from './config.js'
import { listEnabledGroupJids, reloadGroupConfig, type GroupRule } from './group-config.js'
import { listWatchedGroupsWithCounts } from './group-buffer.js'
import { dmAllowlistSize, reloadDmConfig } from './dm-capture.js'
import {
  discoverAvailableGroups,
  getCurrentQr,
  getSelfJid,
  getStatus,
  requestClusterSummary,
  requestGroupSummary,
  resolveDmLids,
  sendWhatsAppGroupMessage,
  sendWhatsAppMessage,
  startPairing,
} from './whatsapp-client.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const auth = req.headers.authorization
  const token = auth?.replace(/^Bearer\s+/i, '')
  if (token !== config.bridgeSecret) {
    res.status(401).json({ error: 'Unauthorized' })
    return
  }
  next()
}

export function createServer(): express.Application {
  const app = express()
  app.use(express.json({ limit: '1mb' }))

  app.get('/health', (_req, res) => {
    res.json({ ok: true })
  })

  app.get('/status', (_req, res) => {
    res.json(getStatus())
  })

  app.get('/qr', async (_req, res) => {
    const qr = getCurrentQr()
    if (!qr) {
      const status = getStatus()
      if (status.connected) {
        return res.json({ connected: true, selfJid: status.selfJid })
      }
      return res.json({ connected: false, qr: null, message: 'Waiting for QR — refresh in a few seconds' })
    }
    const dataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 })
    res.json({ connected: false, qr: dataUrl })
  })

  app.post('/pair', requireAuth, async (_req, res) => {
    try {
      const { connected } = await startPairing()
      const qr = getCurrentQr()
      res.json({
        connected,
        qr: qr ? await QRCode.toDataURL(qr, { width: 320, margin: 2 }) : null,
      })
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Pairing failed' })
    }
  })

  app.get('/', (_req, res) => {
    const htmlPath = join(__dirname, '..', 'public', 'index.html')
    res.type('html').send(readFileSync(htmlPath, 'utf8'))
  })

  app.post('/send', requireAuth, async (req, res) => {
    try {
      const text = String(req.body?.text ?? '').trim()
      if (!text) {
        res.status(400).json({ error: 'text is required' })
        return
      }
      const to = String(req.body?.to ?? getSelfJid())
      if (!isSelfChatJid(to)) {
        res.status(403).json({ error: 'Outbound send blocked — self-chat JIDs only' })
        return
      }
      await sendWhatsAppMessage(to, text)
      res.json({ ok: true, to })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Send failed'
      res.status(503).json({ error: msg })
    }
  })

  /**
   * Narrowly-scoped exception to the self-chat-only guard above: sends only
   * to a JID in WHATSAPP_ALLOWED_GROUP_JIDS. Does not touch `/send`'s guard
   * or `isSelfChatJid` — a completely separate route and allow-list.
   * See docs/specs/tier1-qa-whatsapp-agent.md §5.
   */
  app.post('/send-group', requireAuth, async (req, res) => {
    try {
      const text = String(req.body?.text ?? '').trim()
      const to = String(req.body?.to ?? '').trim()
      if (!text || !to) {
        res.status(400).json({ error: 'to and text are required' })
        return
      }
      if (!isAllowedGroupJid(to)) {
        res.status(403).json({ error: `Outbound send blocked — ${to} is not in WHATSAPP_ALLOWED_GROUP_JIDS` })
        return
      }
      await sendWhatsAppGroupMessage(to, text)
      res.json({ ok: true, to })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Send failed'
      res.status(503).json({ error: msg })
    }
  })

  app.get('/groups', requireAuth, (_req, res) => {
    const jids = new Set(listEnabledGroupJids())
    res.json({
      groups: listWatchedGroupsWithCounts(jids),
      watchList: Array.from(jids),
    })
  })

  app.get('/groups/available', requireAuth, async (_req, res) => {
    try {
      const groups = await discoverAvailableGroups()
      res.json({ groups })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Discover failed'
      res.status(503).json({ error: msg })
    }
  })

  app.post('/config/reload', requireAuth, (req, res) => {
    const raw = req.body?.groups
    if (!Array.isArray(raw)) {
      res.status(400).json({ error: 'groups array is required' })
      return
    }
    const groups: GroupRule[] = raw.map((g: Record<string, unknown>) => ({
      jid: String(g.jid ?? ''),
      name: String(g.name ?? g.jid ?? ''),
      enabled: Boolean(g.enabled),
      fomoEnabled: Boolean(g.fomoEnabled),
      fomoThreshold: Number(g.fomoThreshold) || 5,
      fomoWindowMinutes: Number(g.fomoWindowMinutes) || 5,
      keywords: Array.isArray(g.keywords) ? g.keywords.map(String) : [],
      summaryTimes: Array.isArray(g.summaryTimes) ? g.summaryTimes.map(String) : [],
      labelSummaryTimes: Array.isArray(g.labelSummaryTimes) ? g.labelSummaryTimes.map(String) : [],
      lastFomoAlertAt: g.lastFomoAlertAt ? String(g.lastFomoAlertAt) : null,
    }))
    reloadGroupConfig(groups.filter((g) => g.jid))
    res.json({ ok: true, enabled: groups.filter((g) => g.enabled).length })
  })

  /** Allowlisted 1:1 chats to capture (sent by AK after a person's capture setting changes). */
  app.post('/config/dm', requireAuth, (req, res) => {
    const raw = req.body?.jids
    if (!Array.isArray(raw)) {
      res.status(400).json({ error: 'jids array is required' })
      return
    }
    const count = reloadDmConfig(raw.map((j: unknown) => String(j)))
    resolveDmLids()
    res.json({ ok: true, count })
  })

  app.get('/config/dm', requireAuth, (_req, res) => {
    res.json({ count: dmAllowlistSize() })
  })

  app.post('/groups/summarize', requireAuth, async (req, res) => {
    const groupJid = String(req.body?.groupJid ?? '').trim()
    if (!groupJid) {
      res.status(400).json({ error: 'groupJid is required' })
      return
    }
    const result = await requestGroupSummary(groupJid)
    if (!result.ok) {
      res.status(400).json(result)
      return
    }
    res.json(result)
  })

  app.post('/groups/summarize-cluster', requireAuth, async (req, res) => {
    const clusterName = String(req.body?.clusterName ?? '').trim()
    const rawJids = req.body?.groupJids
    const groupJids = Array.isArray(rawJids) ? rawJids.map((j) => String(j).trim()).filter(Boolean) : []
    if (groupJids.length < 2) {
      res.status(400).json({ error: 'clusterName and at least two groupJids are required' })
      return
    }
    const result = await requestClusterSummary(clusterName || 'אשכול', groupJids)
    if (!result.ok) {
      res.status(400).json(result)
      return
    }
    res.json(result)
  })

  app.post('/groups/summarize-all', requireAuth, async (_req, res) => {
    const results: Record<string, { ok: boolean; error?: string }> = {}
    for (const groupJid of listEnabledGroupJids()) {
      results[groupJid] = await requestGroupSummary(groupJid)
    }
    res.json({ results })
  })

  return app
}
