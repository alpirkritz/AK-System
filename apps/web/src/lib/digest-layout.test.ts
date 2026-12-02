import { describe, expect, it } from 'vitest'
import { splitRunOnDigest } from './digest-layout'

describe('splitRunOnDigest', () => {
  it('splits a run-on digest before each emoji item', () => {
    const text =
      '🟣 סיכום סלאק יומי\n' +
      '🚀 ב-#deployments יצא לדרך ה-rollout של Dragon Drive v28.1.6 ל-iOS, וה-PCRs של KFC CA אושרו למחר ועוד פרטים על הגרסה הזאת והבדיקות שנעשו. ' +
      '📅 מול Tal Zamir סיכמתם לדחות את הסינק לשבוע הבא בגלל יום הכיף של המחלקה והחגים שמתקרבים כולל תכנון מחדש של הפגישות. ' +
      '💼 מול Shani Asaraf סגרתם את נושא בדיקת הטיקטים של M4 ו-M5 ושלחת לה לינק למתנה עם כל הפרטים הנדרשים להמשך הטיפול.'
    const out = splitRunOnDigest(text).split('\n')
    expect(out).toHaveLength(4)
    expect(out[1]!.startsWith('🚀')).toBe(true)
    expect(out[2]!.startsWith('📅')).toBe(true)
    expect(out[3]!.startsWith('💼')).toBe(true)
  })

  it('leaves already structured text alone', () => {
    const text = '🟣 סיכום\n\n*#general*\n• אחד\n• שניים'
    expect(splitRunOnDigest(text)).toBe(text)
  })

  it('does not split a short line with emoji', () => {
    const text = 'בוקר טוב. ☀️ יום נעים. 🙂 להתראות. 👋'
    expect(splitRunOnDigest(text)).toBe(text)
  })
})
