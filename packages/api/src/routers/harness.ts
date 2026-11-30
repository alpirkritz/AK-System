/**
 * Harness — the unified cross-domain context API.
 *
 * `worldState` is what an agent should read instead of assembling its own snapshot:
 * one call returns how much of each domain is indexed, how fresh it is, and what the
 * reasoner currently considers worth acting on.
 */
import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import { protectedProcedure, router } from '../trpc'
import { tasksRouter } from './tasks'
import { HARNESS_SCOPES, personSignals, worldStateSummary, type HarnessScope } from '../services/harness-context'
import { indexHarnessWorldLocked, readScopeStamps } from '../services/harness-index-run'
import { harnessRunState, listRuns, recordRunPushed } from '../services/harness-runs'
import { isGragMirrorEnabled } from '../services/harness-grag'
import {
  dismissInsight,
  insightKindStats,
  listOpenInsights,
  listShadowInsights,
  markInsightActed,
  markInsightsShown,
  reasonAndPersist,
  snoozeInsight,
  type InsightActionResult,
} from '../services/harness-reasoner'
import { readHarnessStamps } from '../services/harness-stamps'
import { completeCommitmentsOfInsight } from '../services/commitment-complete'
import { changeDetectorMode, detectorStats, judgeShadowInsight, listMutes, muteInsightEntity, muteTargetOf, removeMute, visibleMedian, VISIBLE_LIMIT } from '../services/harness-feedback'
import { completeTasksOfInsight } from '../services/commitment-complete'
import { KIND_REGISTRY, kindConfig } from '../services/harness-registry'
import { checkSources, readSources, readSourceStates } from '../services/harness-sources'
import { harnessInsights } from '@ak-system/database'
import { eq } from 'drizzle-orm'
import { projectContext, topicContext } from '../services/harness-entity-context'
import { resolveNamedEntities } from '../services/memory-relevance'
import { backfillAnalysisTags } from '../services/behavioral-backfill'
import { personCoaching, setPersonBehavioral } from '../services/person-coaching'

const severitySchema = z.enum(['info', 'attention', 'urgent'])
const scopeSchema = z.enum(HARNESS_SCOPES as [HarnessScope, ...HarnessScope[]])
const triggerSchema = z.enum(['cron_full', 'cron_hourly', 'incremental', 'manual'])

/** An owner action on a card that is gone, or already closed, is an error the UI can explain. */
function assertInsightAction(result: InsightActionResult): { ok: true } {
  if (result === 'not_found') throw new TRPCError({ code: 'NOT_FOUND', message: 'Insight not found' })
  if (result === 'not_open') throw new TRPCError({ code: 'CONFLICT', message: 'Insight is no longer open' })
  return { ok: true }
}

export const harnessRouter = router({
  /** Tags stored analyses (last 30 days only) within the daily call cap. Resumable and idempotent. */
  backfillAnalysisTags: protectedProcedure
    .input(z.object({ limit: z.number().int().min(1).max(100).default(50) }).optional())
    .mutation(async ({ ctx, input }) => backfillAnalysisTags(ctx.db, { limit: input?.limit ?? 50 })),

  /** Behavioral view of one person: tag counts per world over 30 days plus open behavioral insights. */
  personCoaching: protectedProcedure
    .input(z.object({ personId: z.string().min(1) }))
    .query(({ ctx, input }) => personCoaching(ctx.db, input.personId)),

  /** Mute or unmute behavioral insights for one person. */
  setPersonBehavioral: protectedProcedure
    .input(z.object({ personId: z.string().min(1), enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await setPersonBehavioral(ctx.db, input.personId, input.enabled)
      return { ok: true as const }
    }),

  /** Everything an agent needs about the current state of the world, in one read. */
  worldState: protectedProcedure
    .input(z.object({ insightLimit: z.number().int().min(1).max(20).default(5) }).optional())
    .query(async ({ ctx, input }) => {
      const [summary, insights, stamps, kindStats] = await Promise.all([
        worldStateSummary(ctx.db),
        listOpenInsights(ctx.db, { limit: input?.insightLimit ?? 5 }),
        readHarnessStamps(ctx.db),
        insightKindStats(ctx.db),
      ])
      const totalNodes = Object.values(summary.nodesByKind).reduce((a, b) => a + b, 0)
      const openCount = (await listOpenInsights(ctx.db, { limit: 200 })).length
      const run = await harnessRunState(ctx.db, openCount)
      const sources = await readSources(ctx.db)
      return {
        ...summary,
        totalNodes,
        totalEdges: Object.values(summary.edgesByKind).reduce((a, b) => a + b, 0),
        insights,
        indexedAt: stamps.indexedAt,
        reasonedAt: run.lastReasonedAt ?? stamps.reasonedAt,
        state: run.state,
        lastRunStatus: run.lastRunStatus,
        failingDetectors: run.failingDetectors,
        /** When each part of the world model was last indexed, oldest first. */
        scopes: await readScopeStamps(ctx.db),
        /** Inputs that stopped syncing: what the harness cannot currently see. */
        staleSources: sources.filter((s) => s.state === 'stale').map((s) => ({ source: s.source, lastOkAt: s.lastOkAt })),
        kindStats,
        gragMirror: isGragMirrorEnabled(),
      }
    }),

  insights: protectedProcedure
    .input(z.object({ limit: z.number().int().min(1).max(50).default(20), severity: severitySchema.optional(), tier: z.enum(['insight', 'maintenance']).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const insights = await listOpenInsights(ctx.db, { limit: input?.limit ?? 20, severity: input?.severity, tier: input?.tier })
      // The widget is the owner looking at the cards: this is when "shown" starts counting.
      await markInsightsShown(ctx.db, insights.map((i) => i.id)).catch(() => undefined)
      // Who the card can be muted for ("never show this about X"); null when it has no single subject.
      return insights.map((i) => ({ ...i, muteLabel: muteTargetOf(i)?.label || null }))
    }),

  /** Is the harness itself healthy? `clear` means it ran recently and found nothing; `stale` and `degraded` mean do not trust the silence. */
  status: protectedProcedure.query(async ({ ctx }) => {
    const openCount = (await listOpenInsights(ctx.db, { limit: 200 })).length
    return { ...(await harnessRunState(ctx.db, openCount)), openCount }
  }),

  /** Per insight kind: is it earning its place? Tier, mode, what was shown and what the owner did with it. */
  detectorStats: protectedProcedure.query(async ({ ctx }) => {
    const [stats, states] = await Promise.all([detectorStats(ctx.db), readSourceStates(ctx.db)])
    return stats.map((s) => {
      const verdict = checkSources(kindConfig(s.kind), states)
      // The source that keeps this kind from saying anything right now, if any.
      return { ...s, blockedBy: verdict.run ? null : verdict.reason }
    })
  }),

  /** Every input of the harness: when it last synced, whether it is stale, and which kinds lean on it. */
  sources: protectedProcedure.query(async ({ ctx }) => {
    const sources = await readSources(ctx.db)
    return sources.map((s) => ({
      ...s,
      usedBy: Object.entries(KIND_REGISTRY)
        .filter(([, cfg]) => [...cfg.requires, ...cfg.requiresAny, ...cfg.optional].includes(s.source))
        .map(([kind]) => kind),
    }))
  }),

  /** For a deep link to a card that is no longer in the open list. */
  insightState: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const [row] = await ctx.db.select({ status: harnessInsights.status }).from(harnessInsights).where(eq(harnessInsights.id, input.id))
      return { status: row?.status ?? null }
    }),

  /**
   * Switch one kind between live, shadow (runs, never shown) and off. Going live passes the gate:
   * enough shadow evidence, and while the dashboard is over its limit, one kind in for one out.
   * `override` is the owner's explicit "do it anyway".
   */
  setDetectorMode: protectedProcedure
    .input(z.object({ kind: z.string().min(1), mode: z.enum(['live', 'shadow', 'off']), override: z.boolean().default(false), demoteKind: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      if (!(input.kind in KIND_REGISTRY)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Unknown insight kind' })
      if (input.demoteKind && !(input.demoteKind in KIND_REGISTRY)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Unknown insight kind' })
      // The refusal is an answer, not an error: the page shows the reason and offers the override.
      return changeDetectorMode(ctx.db, input)
    }),

  /** The owner's verdict on one shadow card: the evidence a kind needs before it may go live. */
  judgeShadowInsight: protectedProcedure
    .input(z.object({ id: z.string().min(1), verdict: z.enum(['useful', 'not_useful']).nullable() }))
    .mutation(async ({ ctx, input }) => {
      const result = await judgeShadowInsight(ctx.db, input.id, input.verdict)
      if (result === 'not_found') throw new TRPCError({ code: 'NOT_FOUND', message: 'Insight not found' })
      if (result === 'not_shadow') throw new TRPCError({ code: 'CONFLICT', message: 'Only shadow cards can be judged' })
      return { ok: true as const }
    }),

  /** Median visible cards per day, against the limit a new live kind is weighed by. */
  visibleMedian: protectedProcedure
    .input(z.object({ days: z.number().int().min(1).max(60).default(14) }).optional())
    .query(async ({ ctx, input }) => ({ median: await visibleMedian(ctx.db, input?.days ?? 14), limit: VISIBLE_LIMIT })),

  /** Cards the shadow detectors produced recently: what going live would look like. */
  shadowInsights: protectedProcedure
    .input(z.object({ days: z.number().int().min(1).max(60).default(14) }).optional())
    .query(({ ctx, input }) => listShadowInsights(ctx.db, input?.days ?? 14)),

  mutes: protectedProcedure.query(({ ctx }) => listMutes(ctx.db)),

  removeMute: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      if (!(await removeMute(ctx.db, input.id))) throw new TRPCError({ code: 'NOT_FOUND', message: 'Mute not found' })
      return { ok: true as const }
    }),

  /** The run ledger, newest first. */
  runs: protectedProcedure
    .input(z.object({ limit: z.number().int().min(1).max(100).default(20) }).optional())
    .query(({ ctx, input }) => listRuns(ctx.db, { limit: input?.limit ?? 20 })),

  /** Delivery happens after the reasoner run is closed; the push step reports back here. */
  recordPushed: protectedProcedure
    .input(z.object({ runId: z.string().min(1), pushed: z.number().int().min(0), error: z.string().max(300).optional() }))
    .mutation(async ({ ctx, input }) => {
      await recordRunPushed(ctx.db, input.runId, input.pushed, input.error)
      return { ok: true as const }
    }),

  /** Every world-model node reachable from one person — meetings, commitments, chat. */
  personSignals: protectedProcedure
    .input(z.object({ personId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const signals = await personSignals(ctx.db, input.personId)
      if (!signals) throw new TRPCError({ code: 'NOT_FOUND', message: 'Person not found' })
      // Asked for by person in SQL: a card about them is shown here even when it ranks below the global top.
      const insights = await listOpenInsights(ctx.db, { limit: 20, personId: input.personId })
      return { ...signals, insights }
    }),

  /** Brief, tasks, meetings, people, insights and memories for one project (by id or name). */
  projectContext: protectedProcedure
    .input(z.object({ projectId: z.string().optional(), name: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      let id = input.projectId
      if (!id && input.name) {
        const { links } = await resolveNamedEntities(ctx.db, { projects: [input.name] })
        id = links[0]?.entityId
      }
      return id ? projectContext(ctx.db, id) : { notFound: true as const }
    }),

  /** Meetings, tasks, WhatsApp groups and memories that carry one topic token. */
  topicContext: protectedProcedure
    .input(z.object({ topic: z.string().min(1) }))
    .query(async ({ ctx, input }) => topicContext(ctx.db, input.topic)),

  /** Manual re-index. The cron does this on a schedule; this is the "now" button. */
  syncToGraph: protectedProcedure
    .input(z.object({ scopes: z.array(scopeSchema).optional(), windowDays: z.number().int().min(1).max(365).optional(), trigger: triggerSchema.optional() }).optional())
    .mutation(async ({ ctx, input }) =>
      indexHarnessWorldLocked(ctx.db, { scopes: input?.scopes, windowDays: input?.windowDays, trigger: input?.trigger }),
    ),

  /** Re-run the detectors without waiting for the cron. */
  runReasoner: protectedProcedure
    .input(z.object({ phraseChangedOnly: z.boolean().default(false), trigger: triggerSchema.optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      const result = await reasonAndPersist(ctx.db, new Date(), {
        phraseChangedOnly: input?.phraseChangedOnly ?? false,
        trigger: input?.trigger,
      })
      return {
        created: result.created,
        updated: result.updated,
        reopened: result.reopened,
        retired: result.retired,
        model: result.model,
        count: result.insights.length,
        runId: result.runId,
        status: result.status,
        failed: result.detectors.filter((d) => d.status !== 'ok' && d.status !== 'not_configured').map((d) => d.name),
      }
    }),

  /** "טיפלתי". By default the commitments the card is about are closed as done with it. */
  markActed: protectedProcedure
    .input(z.object({ id: z.string().min(1), closeUnderlying: z.boolean().default(true), closeTasks: z.boolean().default(false) }))
    .mutation(async ({ ctx, input }) => {
      const result = assertInsightAction(await markInsightActed(ctx.db, input.id))
      // Tasks first: closing a commitment detaches nothing, but the task ids are read from the commitments.
      let tasksClosed = 0
      if (input.closeTasks) {
        for (const taskId of await completeTasksOfInsight(ctx.db, input.id)) {
          // Through tasks.update so a Notion-synced task is closed there too.
          await tasksRouter.createCaller(ctx).update({ id: taskId, status: 'done' })
          tasksClosed++
        }
      }
      const commitmentsClosed = input.closeUnderlying ? await completeCommitmentsOfInsight(ctx.db, input.id) : 0
      return { ...result, commitmentsClosed, tasksClosed }
    }),

  /**
   * `wrong` = the card stated something untrue: it never returns for the same items.
   * `muteEntity` = never show this kind about this person / project again.
   */
  dismissInsight: protectedProcedure
    .input(z.object({ id: z.string().min(1), reason: z.enum(['wrong', 'not_relevant']).default('not_relevant'), muteEntity: z.boolean().default(false) }))
    .mutation(async ({ ctx, input }) => {
      const result = assertInsightAction(await dismissInsight(ctx.db, input.id, input.reason))
      const muted = input.muteEntity ? await muteInsightEntity(ctx.db, input.id) : null
      return { ...result, muted: muted?.label ?? null }
    }),

  /** "לא עכשיו" — not a verdict on the card; it sleeps and wakes early if it turns urgent. */
  snoozeInsight: protectedProcedure
    .input(z.object({ id: z.string().min(1), days: z.union([z.literal(1), z.literal(3), z.literal(7)]) }))
    .mutation(async ({ ctx, input }) => assertInsightAction(await snoozeInsight(ctx.db, input.id, input.days))),
})
