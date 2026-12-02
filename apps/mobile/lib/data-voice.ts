/**
 * Voice tRPC wrappers added for mobile ↔ web parity (transcript, speaker identification, recent
 * recordings). Upload / analysis helpers stay in lib/voice.ts. Shapes are hand-written from
 * packages/api/src/routers/voice.ts.
 */
import { API_URL, CLIENT_HEADER } from './api'
import { createTrpcClient } from './trpc'
import type { MobileVoiceRecording } from './voice'

export type VoiceTranscriptSegment = {
  speakerKey: string
  speakerName: string | null
  startMs: number
  endMs: number
  text: string
}

export type VoiceTranscript = {
  recordingId: string
  status: string
  error: string | null
  /** The stored plain transcript — the fallback when diarization produced no segments. */
  text: string | null
  segments: VoiceTranscriptSegment[]
}

export type VoiceSpeaker = {
  speakerLabel: string
  /** 'unknown' | 'auto' | 'confirmed' | 'skipped' … */
  state: string
  personId: string | null
  personName: string | null
  sampleStartMs: number
  sampleEndMs: number
  sampleText: string
  segmentCount: number
  candidate?: boolean
}

export async function fetchVoiceTranscript(token: string, recordingId: string): Promise<VoiceTranscript> {
  const client = createTrpcClient(token)
  const res = (await client.voice.transcript.query({ recordingId })) as VoiceTranscript
  return { ...res, segments: Array.isArray(res.segments) ? res.segments : [] }
}

export async function fetchVoiceSpeakers(token: string, recordingId: string): Promise<VoiceSpeaker[]> {
  const client = createTrpcClient(token)
  return ((await client.voice.speakers.query({ recordingId })) ?? []) as VoiceSpeaker[]
}

/** Saves every answer with one call; the analysis re-runs once on the server. */
export async function identifyVoiceSpeakers(
  token: string,
  recordingId: string,
  answers: { speakerLabel: string; personId: string | null }[],
): Promise<{ analysisRefreshed: boolean; analysisError: string | null }> {
  const client = createTrpcClient(token)
  const res = (await client.voice.identifySpeakers.mutate({ recordingId, answers })) as {
    analysisRefreshed?: boolean
    analysisError?: string | null
  }
  return { analysisRefreshed: res.analysisRefreshed === true, analysisError: res.analysisError ?? null }
}

export async function fetchRecentRecordings(token: string, limit = 10): Promise<MobileVoiceRecording[]> {
  const client = createTrpcClient(token)
  const res = (await client.voice.list.query({ limit })) as { recordings?: MobileVoiceRecording[] }
  return res.recordings ?? []
}

/** expo-audio source for `/api/voice/{id}/audio` (Range-capable, owner-only) with the bearer token. */
export function voiceAudioSource(token: string, recordingId: string): { uri: string; headers: Record<string, string> } {
  return {
    uri: `${API_URL}/api/voice/${encodeURIComponent(recordingId)}/audio`,
    headers: {
      Authorization: `Bearer ${token}`,
      'X-AK-Client': CLIENT_HEADER,
      'ngrok-skip-browser-warning': 'true',
    },
  }
}
