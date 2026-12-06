import Link from 'next/link'

export const metadata = { title: 'ARO — Privacy Policy' }

const CONTACT_EMAIL = 'alpirkritz@gmail.com'

export default function PrivacyPage() {
  return (
    <main className="min-h-[100dvh] flex items-center justify-center p-4 bg-[#0e1626]">
      <div className="card w-full max-w-xl p-8 space-y-4">
        <h1 className="text-xl font-semibold">מדיניות פרטיות / Privacy Policy</h1>

        <section className="space-y-2 text-sm text-[#b8c4de]">
          <p>
            ARO היא כלי אישי פרטי של משתמש יחיד. המידע נשמר על שרת בבעלות הבעלים ואינו נמכר או
            משותף עם צדדים שלישיים. הגישה לאפליקציה מוגבלת לחשבון Google של הבעלים.
          </p>
          <p>האפליקציה מבקשת את ההרשאות הבאות בחשבון ה-Google של הבעלים בלבד:</p>
          <ul className="list-disc ps-5 space-y-1">
            <li>
              <span dir="ltr">calendar.readonly</span> ו-<span dir="ltr">calendar.events</span> —
              קריאת אירועי היומן לצורך הצגת פגישות והכנה אליהן. הכתיבה מוגבלת לדחיית הזמנה בשם
              הבעלים ולעותקים ששייכים לאפליקציה עצמה.
            </li>
            <li>
              <span dir="ltr">gmail.readonly</span> — חיפוש וקריאה של הודעות כדי לקשר מיילים לאנשים,
              לפגישות ולהתחייבויות, ולייבא דוחות ברוקר. האפליקציה לא שולחת, משנה או מוחקת מיילים.
            </li>
            <li>
              <span dir="ltr">contacts.readonly</span> — קריאת אנשי הקשר של הבעלים כדי להשלים טלפון,
              חברה ותפקיד אצל אנשים במערכת.
            </li>
            <li>
              <span dir="ltr">userinfo.email</span> — זיהוי חשבון ה-Google המחובר.
            </li>
            <li>
              <span dir="ltr">drive.file</span> — גיבויים מוצפנים בקבצים ובתיקיות שהאפליקציה עצמה
              יצרה ב-Drive. היא אינה קוראת קבצים אחרים.
            </li>
          </ul>
          <p>
            תוכן מנתוני Google עשוי להישלח למודל בינה מלאכותית (Gemini API של Google) אך ורק כדי
            להפיק סיכומים ותשובות עבור הבעלים. המפעיל אינו משתמש בנתונים אלה לפרסום ואינו מאמן
            בהם מודלים.
          </p>
          <p>
            השימוש במידע שמתקבל מ-Google APIs ובהעברתו לאפליקציה אחרת עומד בדרישות{' '}
            <a
              className="underline"
              dir="ltr"
              href="https://developers.google.com/terms/api-services-user-data-policy"
            >
              Google API Services User Data Policy
            </a>
            , כולל דרישות ה-Limited Use.
          </p>
        </section>

        <section className="space-y-2 text-sm text-[#b8c4de]" dir="ltr">
          <p>
            ARO is a private, single-user tool. Data is stored on a server owned by its operator and
            is never sold or shared with third parties. Access is restricted to the owner&apos;s
            Google account.
          </p>
          <p>The app requests these Google scopes, only for the owner&apos;s own account:</p>
          <ul className="list-disc ps-5 space-y-1">
            <li>
              <code>calendar.readonly</code>, <code>calendar.events</code>: read calendar events to
              show meetings and prepare for them. Writes are limited to declining an invitation on the
              owner&apos;s behalf and to copies owned by the app itself.
            </li>
            <li>
              <code>gmail.readonly</code>: search and read messages to link email to people,
              meetings and commitments, and to import broker statements. The app never sends,
              modifies or deletes email.
            </li>
            <li>
              <code>contacts.readonly</code>: read the owner&apos;s contacts to fill in phone,
              company and job title for people in the app.
            </li>
            <li>
              <code>userinfo.email</code>: identify which Google account is connected.
            </li>
            <li>
              <code>drive.file</code>: encrypted (age) backups in files and folders the app created
              itself. It does not read, list or modify any other file in Drive.
            </li>
          </ul>
          <p>
            Content from Google user data may be sent to an AI model (Google Gemini API) solely to
            produce summaries and answers for the owner. The operator does not use this data for
            advertising and does not use it to develop or train AI models.
          </p>
          <p>
            ARO&apos;s use and transfer to any other app of information received from Google APIs
            adheres to the{' '}
            <a
              className="underline"
              href="https://developers.google.com/terms/api-services-user-data-policy"
            >
              Google API Services User Data Policy
            </a>
            , including the Limited Use requirements.
          </p>
          <p>
            Contact: <a className="underline" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
          </p>
        </section>

        <Link href="/about" className="text-sm text-[#2dd4bf] underline">
          About / אודות
        </Link>
      </div>
    </main>
  )
}
