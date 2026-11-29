'use client'

import { format } from 'date-fns'
import { Play, Power } from 'lucide-react'
import { trpc } from '@/lib/trpc'

/**
 * Owner control for the Slack cron: commitment scan plus behavioral digests. Switch it off, see the
 * last run, run it now. Rendered in Settings > Slack and /agents/manage.
 */
export function SlackCronPanel() {
  const utils = trpc.useUtils()
  const { data } = trpc.slack.cronStatus.useQuery()
  const refresh = () => utils.slack.cronStatus.invalidate()
  const toggle = trpc.slack.setCronEnabled.useMutation({ onSuccess: refresh })
  const run = trpc.slack.runScan.useMutation({ onSuccess: refresh })
  if (!data) return null

  const last = data.lastResult
  const errors = last?.error ? [last.error] : last?.errors ?? []

  return (
    <section className="card p-4 space-y-3 text-sm" data-testid="slack-cron-panel">
      <div className="flex items-center gap-2">
        <h3 className="font-semibold text-[#eef3fb]">סריקת Slack אוטומטית</h3>
        <span className={`pill text-[10px] ${data.enabled ? '' : 'opacity-60'}`} data-testid="slack-cron-state">
          {data.enabled ? 'פעילה' : 'כבויה'}
        </span>
      </div>
      <p className="text-xs text-[#97a4c2] leading-relaxed">
        כל 10 דקות: הצעת התחייבויות מערוצים והודעות ישירות מופעלים, ותיוג יומי של דפוסי שיחה (עד 100 קריאות ביום, 30 ימים אחורה).
      </p>

      <dl className="text-xs text-[#b8c4dc] space-y-1" data-testid="slack-cron-last">
        <div className="flex gap-2">
          <dt className="text-[#5a688c]">ריצה אחרונה</dt>
          <dd>{data.lastRunAt ? format(new Date(data.lastRunAt), 'dd/MM HH:mm') : 'עדיין לא רצה'}</dd>
        </div>
        {last?.commitments && (
          <div className="flex gap-2">
            <dt className="text-[#5a688c]">התחייבויות</dt>
            <dd>{last.commitments.commitments} ב-{last.commitments.channels} ערוצים</dd>
          </div>
        )}
        {last?.digests && (
          <div className="flex gap-2">
            <dt className="text-[#5a688c]">תיוג שיחות</dt>
            <dd>{last.digests.tagged} חדשות · נשארו {last.digests.capLeft} קריאות להיום</dd>
          </div>
        )}
      </dl>
      {errors.length > 0 && (
        <p className="text-xs text-[#ff8f8f]" role="alert" data-testid="slack-cron-errors">{errors.join(' · ')}</p>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn inline-flex items-center gap-1.5"
          disabled={toggle.isPending}
          aria-pressed={data.enabled}
          onClick={() => toggle.mutate({ enabled: !data.enabled })}
          data-testid="slack-cron-toggle"
        >
          <Power className="w-3.5 h-3.5" aria-hidden />
          {data.enabled ? 'כבה סריקה' : 'הפעל סריקה'}
        </button>
        <button
          type="button"
          className="btn inline-flex items-center gap-1.5"
          disabled={run.isPending}
          onClick={() => run.mutate()}
          data-testid="slack-cron-run"
        >
          <Play className="w-3.5 h-3.5" aria-hidden />
          {run.isPending ? 'רץ…' : 'הרץ עכשיו'}
        </button>
      </div>
    </section>
  )
}
