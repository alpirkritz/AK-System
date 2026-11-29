'use client'

import { BellOff, Bell, Sparkles } from 'lucide-react'
import { trpc } from '@/lib/trpc'

/**
 * "מה אני עושה איתה/איתו": the owner's own conversation patterns with this person over the last
 * 30 days, grouped by world. Shown on every person card; below the minimum it shows the counter
 * rather than a conclusion (docs/specs/harness-behavioral-insights.md).
 */
export function PersonCoachingSection({ personId }: { personId: string }) {
  const utils = trpc.useUtils()
  const { data } = trpc.harness.personCoaching.useQuery({ personId })
  const toggle = trpc.harness.setPersonBehavioral.useMutation({
    onSuccess: () => utils.harness.personCoaching.invalidate({ personId }),
  })
  if (!data) return null

  return (
    <section className="mb-5" data-testid="person-coaching">
      <div className="flex items-center gap-2 mb-2">
        <h3 className="text-[11px] font-semibold text-[#5a688c] uppercase tracking-wider flex items-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5" aria-hidden />
          מה אני עושה איתו/איתה
        </h3>
        <button
          type="button"
          className="ms-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[#5a688c] hover:text-[#eef3fb] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#e8c547]"
          aria-pressed={!data.enabled}
          disabled={toggle.isPending}
          onClick={() => toggle.mutate({ personId, enabled: !data.enabled })}
          data-testid="person-coaching-toggle"
        >
          {data.enabled ? <BellOff className="w-3 h-3" aria-hidden /> : <Bell className="w-3 h-3" aria-hidden />}
          {data.enabled ? 'השתק תובנות' : 'הפעל תובנות'}
        </button>
      </div>

      <div className="card p-3 space-y-3 text-xs">
        {!data.enabled ? (
          <p className="text-[#97a4c2]" data-testid="person-coaching-muted">תובנות על השיחות עם האדם הזה מושתקות.</p>
        ) : data.insufficient ? (
          <p className="text-[#97a4c2]" data-testid="person-coaching-insufficient">
            אין עדיין מספיק נתונים ({data.conversations}/{data.minConversations})
          </p>
        ) : (
          <>
            {data.insights.map((i) => (
              <div key={i.id} className="rounded-md bg-[#162036] px-2.5 py-2" data-testid="person-coaching-insight">
                <p className="font-semibold text-[#eef3fb]">{i.title}</p>
                <p className="leading-relaxed text-[#b8c4dc]">{i.body}</p>
              </div>
            ))}
            {data.groups.map((g) => (
              <div key={g.workspaceId ?? 'general'} data-testid="person-coaching-group">
                <h4 className="text-[11px] font-semibold text-[#5a688c] mb-1">
                  {g.workspaceName} · {g.conversations} שיחות
                </h4>
                <ul className="flex flex-wrap gap-1.5">
                  {g.selfTags.map((t) => (
                    <li key={`s-${t.tag}`} className="pill text-[10px]" title="מה אני עושה">
                      {t.label} · {t.count}
                    </li>
                  ))}
                  {g.personTags.map((t) => (
                    <li key={`p-${t.tag}`} className="pill text-[10px]" title="מה עלה אצלו/ה">
                      {t.label} · {t.count}
                    </li>
                  ))}
                  {g.selfTags.length === 0 && g.personTags.length === 0 && (
                    <li className="text-[#5a688c]">אין תיוגים בשיחות האלה</li>
                  )}
                </ul>
              </div>
            ))}
          </>
        )}
      </div>
    </section>
  )
}
