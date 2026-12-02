import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { and, eq } from 'drizzle-orm'
import { personWorkspaces } from '@ak-system/database'
import { router, protectedProcedure } from '../trpc'
import { importOrgChart, listOrgWorlds, loadOrgChart, writeOrgMarkdown } from '../services/org-chart'

const rowSchema = z.object({
  name: z.string().min(1),
  supervisor: z.string().nullable().optional(),
  location: z.string().nullable().optional(),
  type: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  aliases: z.array(z.string()).optional(),
})

export const orgChartRouter = router({
  worlds: protectedProcedure.query(({ ctx }) => listOrgWorlds(ctx.db)),

  tree: protectedProcedure
    .input(z.object({ worldId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const chart = await loadOrgChart(ctx.db, input.worldId)
      if (!chart) throw new TRPCError({ code: 'NOT_FOUND', message: 'העולם לא נמצא' })
      return chart
    }),

  import: protectedProcedure
    .input(z.object({ worldId: z.string().min(1), rootName: z.string().nullable().optional(), rows: z.array(rowSchema).min(1).max(2000) }))
    .mutation(async ({ ctx, input }) => {
      try {
        const result = await importOrgChart(ctx.db, input)
        await writeOrgMarkdown(ctx.db, input.worldId)
        return result
      } catch (err) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: err instanceof Error ? err.message : 'ייבוא נכשל' })
      }
    }),

  updateMember: protectedProcedure
    .input(
      z.object({
        personId: z.string().min(1),
        worldId: z.string().min(1),
        title: z.string().nullable().optional(),
        location: z.string().nullable().optional(),
        employmentType: z.enum(['fte', 'contractor']).nullable().optional(),
        stakeholderNotes: z.string().nullable().optional(),
        reportsToPersonId: z.string().nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { personId, worldId, ...rest } = input
      if (rest.reportsToPersonId && rest.reportsToPersonId === personId) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'אדם לא יכול לדווח לעצמו' })
      }
      if (rest.reportsToPersonId) {
        // Walk up from the proposed manager; reaching this person would make a cycle.
        const rows = await ctx.db
          .select({ personId: personWorkspaces.personId, managerId: personWorkspaces.reportsToPersonId })
          .from(personWorkspaces)
          .where(eq(personWorkspaces.workspaceId, worldId))
        const up = new Map(rows.map((r) => [r.personId, r.managerId]))
        if (!up.has(rest.reportsToPersonId)) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'המנהל לא שייך לעולם הזה' })
        }
        for (let cur: string | null | undefined = rest.reportsToPersonId, hops = 0; cur && hops < 500; cur = up.get(cur), hops++) {
          if (cur === personId) throw new TRPCError({ code: 'BAD_REQUEST', message: 'זה ייצור מעגל: האדם כבר נמצא מעל המנהל שנבחר' })
        }
      }
      const patch: Record<string, string | null> = { updatedAt: new Date().toISOString() }
      for (const [k, v] of Object.entries(rest)) if (v !== undefined) patch[k] = typeof v === 'string' ? v.trim() || null : v
      const res = await ctx.db
        .update(personWorkspaces)
        .set(patch)
        .where(and(eq(personWorkspaces.personId, personId), eq(personWorkspaces.workspaceId, worldId)))
        .returning({ id: personWorkspaces.id })
      if (res.length === 0) throw new TRPCError({ code: 'NOT_FOUND', message: 'האדם לא שייך לעולם הזה' })
      await writeOrgMarkdown(ctx.db, worldId)
      return { ok: true }
    }),
})
