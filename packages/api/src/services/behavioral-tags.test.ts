import { describe, expect, it } from 'vitest'
import { isTaggable, normalizeBehavioralTags, verifyQuote } from './behavioral-tags'

const transcript =
  'אני תמיד אומרת את זה, אבל זה חוסר ביטחון אישי שלי. אני עושה המון דברים שאין עליהם קרדיט, והם קרו בזכותי. ' +
  'א'.repeat(1500)

describe('verifyQuote', () => {
  it('matches despite whitespace and punctuation differences', () => {
    expect(verifyQuote('אני עושה   המון דברים שאין עליהם קרדיט', transcript)).toBe(true)
  })
  it('rejects text that is not in the transcript or is too short', () => {
    expect(verifyQuote('זה לא נאמר אף פעם בשיחה', transcript)).toBe(false)
    expect(verifyQuote('קרדיט', transcript)).toBe(false)
    expect(verifyQuote(null, transcript)).toBe(false)
  })
})

describe('normalizeBehavioralTags', () => {
  it('keeps known tags, drops unknown ones and dedupes', () => {
    const out = normalizeBehavioralTags(
      {
        improveTags: ['small_talk_long', 'small_talk_long', 'made_up'],
        personTags: [
          { tag: 'recognition_need', personId: 'p1', quote: 'אני עושה המון דברים שאין עליהם קרדיט' },
          { tag: 'recognition_need', personId: 'p1', quote: 'duplicate' },
          { tag: 'impostor', personId: 'p1', quote: 'x' },
        ],
      },
      transcript,
      ['p1'],
    )
    expect(out.improveTags).toEqual(['small_talk_long'])
    expect(out.personTags).toHaveLength(1)
    expect(out.personTags[0]).toMatchObject({ personId: 'p1', tag: 'recognition_need', verified: true })
  })

  it('nulls a personId outside the candidates and flags an invented quote as unverified', () => {
    const out = normalizeBehavioralTags(
      { personTags: [{ tag: 'overload', personId: 'ghost', quote: 'משפט שהומצא לגמרי כאן' }] },
      transcript,
      ['p1'],
    )
    expect(out.personTags[0]).toMatchObject({ personId: null, verified: false })
  })
})

describe('isTaggable', () => {
  it('needs a long enough transcript', () => {
    expect(isTaggable('קצר')).toBe(false)
    expect(isTaggable(transcript)).toBe(true)
  })
})
