/**
 * A suggested contact for an unlinked Slack member, shown in "אנשים מסלאק" with a one-click link.
 * Never links by itself. Slack names are usually English and contacts often Hebrew, so besides the
 * shared resolver (exact / near-miss names) we compare a consonant skeleton of each name token
 * ("David Kotin" ≈ "דוד קוטין"). docs/specs/slack-ec2-sync-whatsapp-parity.md
 */
import { ne } from 'drizzle-orm'
import { people, type getDb } from '@ak-system/database'
import { levenshtein } from './people-duplicates'
import { resolvePerson } from './person-resolution'

type Db = ReturnType<typeof getDb>

export interface MemberSuggestion {
  personId: string
  name: string
  reason: 'name' | 'transliteration'
}

const HEBREW: Record<string, string> = {
  ב: 'b', ג: 'g', ד: 'd', ה: 'h', ז: 'z', ח: 'h', ט: 't', כ: 'k', ך: 'k', ל: 'l', מ: 'm', ם: 'm',
  נ: 'n', ן: 'n', ס: 's', פ: 'p', ף: 'p', צ: 'z', ץ: 'z', ק: 'k', ר: 'r', ש: 's', ת: 't',
  // Vowel carriers drop out, like Latin vowels do. ו is either "v" or a vowel, so it becomes the
  // marker `w`, which `variants` reads both ways.
  א: '', ע: '', י: '', ו: 'w',
}

/** Consonant skeleton of one name token, comparable across Hebrew and Latin spelling. */
export function nameSkeleton(token: string): string {
  return rawSkeleton(token).replace(/(.)\1+/g, '$1').replace(/(.)h$/, '$1')
}

function rawSkeleton(token: string): string {
  const t = token.toLowerCase().replace(/[׳'’`´֑-ׇ]/g, '')
  let out: string
  if (/[א-ת]/.test(t)) {
    out = [...t].map((ch) => HEBREW[ch] ?? '').join('')
  } else {
    out = t
      .replace(/[^a-z]/g, '')
      .replace(/sch|sh/g, 's')
      .replace(/ch|kh/g, 'h')
      .replace(/ph/g, 'p')
      .replace(/th/g, 't')
      .replace(/tz|ts/g, 'z')
      .replace(/ck|c|q/g, 'k')
      .replace(/x/g, 'ks')
      .replace(/j/g, 'g')
      .replace(/f/g, 'p')
      .replace(/[vw]/g, 'b')
      .replace(/[aeiouy]/g, '')
  }
  return out
}

/** The ו marker read as "v" and as a vowel. */
function variants(skeleton: string): string[] {
  if (!skeleton.includes('w')) return [skeleton]
  const collapse = (x: string) => x.replace(/(.)\1+/g, '$1')
  return [...new Set([collapse(skeleton.replace(/w/g, 'b')), collapse(skeleton.replace(/w/g, ''))])]
}

function tokens(name: string): string[] {
  return name
    .split(/[\s,.\-_()]+/)
    .map(nameSkeleton)
    .filter((s) => s.replace(/w/g, '').length >= 1)
}

function close(a: string, b: string): boolean {
  for (const x of variants(a)) {
    for (const y of variants(b)) {
      if (x === y) return true
      if (Math.min(x.length, y.length) >= 3 && levenshtein(x, y) <= 1) return true
    }
  }
  return false
}

/**
 * True when every token of the shorter name has a close skeleton in the longer one, and at least
 * two tokens matched when both names have two or more (first name alone is too weak).
 */
export function transliterationMatch(a: string, b: string): boolean {
  const ta = tokens(a)
  const tb = tokens(b)
  if (ta.length === 0 || tb.length === 0) return false
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta]
  const used = new Set<number>()
  for (const s of short) {
    const i = long.findIndex((l, idx) => !used.has(idx) && close(s, l))
    if (i < 0) return false
    used.add(i)
  }
  return Math.min(ta.length, tb.length) >= 2 ? used.size >= 2 : true
}

/** Best single suggestion per member, or null. Loads people once for a batch of members. */
export async function suggestPeopleForMembers(
  db: Db,
  members: { userId: string; name: string; email: string | null }[],
): Promise<Map<string, MemberSuggestion>> {
  const out = new Map<string, MemberSuggestion>()
  if (members.length === 0) return out
  const rows = await db.select({ id: people.id, name: people.name }).from(people).where(ne(people.status, 'ignored'))
  for (const m of members) {
    const res = await resolvePerson(db, { name: m.name })
    if (res.kind === 'match') {
      const p = rows.find((r) => r.id === res.personId)
      if (p) {
        out.set(m.userId, { personId: p.id, name: p.name, reason: 'name' })
        continue
      }
    }
    if (res.kind === 'suggestion' && res.candidates.length === 1) {
      out.set(m.userId, { personId: res.candidates[0]!.id, name: res.candidates[0]!.name, reason: 'name' })
      continue
    }
    const hits = rows.filter((r) => transliterationMatch(m.name, r.name))
    if (hits.length === 1) out.set(m.userId, { personId: hits[0]!.id, name: hits[0]!.name, reason: 'transliteration' })
  }
  return out
}
