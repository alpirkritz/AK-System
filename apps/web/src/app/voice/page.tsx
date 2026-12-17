'use client'

import { Suspense, useEffect } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { VoiceCapture } from './components/VoiceCapture'

/** Recording a calendar meeting happens on the meeting page itself; this page is for free recordings and results. */
function VoiceRoute() {
  const router = useRouter()
  const meetingId = useSearchParams().get('meeting')
  useEffect(() => {
    if (meetingId) router.replace(`/meetings/${encodeURIComponent(meetingId)}?record=1`)
  }, [meetingId, router])
  if (meetingId) return <div className="card text-sm text-[#5a688c]">טוען…</div>
  return <VoiceCapture />
}

export default function VoicePage() {
  return (
    <Suspense fallback={<div className="card text-sm text-[#5a688c]">טוען…</div>}>
      <VoiceRoute />
    </Suspense>
  )
}
