import Database from 'better-sqlite3'
import { drizzle as drizzleSqlite } from 'drizzle-orm/better-sqlite3'
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schemaSqlite from './schema'
import * as schemaPg from './schema.pg'
import * as fs from 'fs'
import * as path from 'path'

function usePostgres(): boolean {
  return Boolean(process.env.DATABASE_URL)
}

export function getDbPath(): string {
  if (process.env.DATABASE_PATH) {
    const p = process.env.DATABASE_PATH
    return path.isAbsolute(p) ? p : path.resolve(process.cwd(), p)
  }
  const cwd = process.cwd()
  const sep = path.sep
  const inWeb = cwd.endsWith('web') || cwd.includes(`${sep}web${sep}`)
  const base = inWeb ? cwd : path.join(cwd, 'apps', 'web')
  return path.join(base, 'data', 'ak_system.sqlite')
}

const CALENDAR_COLUMNS = [
  'ALTER TABLE meetings ADD COLUMN end_time TEXT',
  'ALTER TABLE meetings ADD COLUMN location TEXT',
  'ALTER TABLE meetings ADD COLUMN calendar_event_id TEXT',
  'ALTER TABLE meetings ADD COLUMN calendar_source TEXT',
  'ALTER TABLE meetings ADD COLUMN category TEXT',
  'ALTER TABLE meetings ADD COLUMN series_id TEXT',
  'ALTER TABLE meetings ADD COLUMN type_id TEXT',
  'ALTER TABLE meetings ADD COLUMN notion_page_id TEXT',
  'CREATE INDEX IF NOT EXISTS idx_meetings_notion_page_id ON meetings(notion_page_id)',
  "ALTER TABLE meetings ADD COLUMN source TEXT NOT NULL DEFAULT 'calendar'",
  'ALTER TABLE meetings ADD COLUMN source_note_id TEXT REFERENCES meeting_notes(id) ON DELETE SET NULL',
  'CREATE INDEX IF NOT EXISTS idx_meetings_source ON meetings(source)',
  'CREATE INDEX IF NOT EXISTS idx_meetings_source_note_id ON meetings(source_note_id)',
  'ALTER TABLE meetings ADD COLUMN calendar_id TEXT',
]

const MEETING_STRUCTURE_TABLES = [
  `CREATE TABLE IF NOT EXISTS meeting_series (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    cadence TEXT,
    recurrence_day TEXT,
    rolling_notes TEXT,
    google_recurring_event_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_meeting_series_google_recurring_event_id ON meeting_series(google_recurring_event_id)`,
  `CREATE TABLE IF NOT EXISTS meeting_types (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT DEFAULT '#8b5cf6',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_meetings_series_id ON meetings(series_id)`,
  `CREATE INDEX IF NOT EXISTS idx_meetings_type_id ON meetings(type_id)`,
  `CREATE TABLE IF NOT EXISTS meeting_analyses (
    id TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL,
    meeting_note_id TEXT,
    source TEXT NOT NULL,
    transcript_text TEXT,
    audio_path TEXT,
    hat_name TEXT,
    topic TEXT,
    mood TEXT,
    subtext TEXT,
    key_insight TEXT,
    score INTEGER,
    score_rationale TEXT,
    kaizen_keep TEXT,
    kaizen_improve TEXT,
    open_question TEXT,
    participants_json TEXT,
    action_items_json TEXT,
    model TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    error TEXT,
    consent_confirmed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
    FOREIGN KEY (meeting_note_id) REFERENCES meeting_notes(id) ON DELETE SET NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_meeting_analyses_meeting_id ON meeting_analyses(meeting_id)`,
  `CREATE INDEX IF NOT EXISTS idx_meeting_analyses_status ON meeting_analyses(status)`,
  `CREATE INDEX IF NOT EXISTS idx_meeting_analyses_source ON meeting_analyses(source)`,
  `CREATE TABLE IF NOT EXISTS meeting_preps (
    id TEXT PRIMARY KEY NOT NULL,
    meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    agent_id TEXT,
    source TEXT NOT NULL,
    body_text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_meeting_preps_meeting_id ON meeting_preps(meeting_id)`,
  `CREATE TABLE IF NOT EXISTS meeting_topics (
    id TEXT PRIMARY KEY NOT NULL,
    body TEXT NOT NULL,
    note TEXT,
    person_id TEXT REFERENCES people(id) ON DELETE CASCADE,
    series_id TEXT REFERENCES meeting_series(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'open',
    deferred_count INTEGER NOT NULL DEFAULT 0,
    last_deferred_meeting_id TEXT REFERENCES meetings(id) ON DELETE SET NULL,
    handled_meeting_id TEXT REFERENCES meetings(id) ON DELETE SET NULL,
    handled_at TEXT,
    task_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_meeting_topics_person_id ON meeting_topics(person_id)`,
  `CREATE INDEX IF NOT EXISTS idx_meeting_topics_series_id ON meeting_topics(series_id)`,
  `CREATE INDEX IF NOT EXISTS idx_meeting_topics_status ON meeting_topics(status)`,
  `CREATE INDEX IF NOT EXISTS idx_meeting_topics_handled_meeting_id ON meeting_topics(handled_meeting_id)`,
]

/** Person/circle context: series rosters, per-occurrence exceptions, WhatsApp sender links, duplicate reviews. */
const PERSON_CONTEXT_TABLES = [
  'ALTER TABLE user_settings ADD COLUMN duplicates_notified_pairs TEXT',
  'ALTER TABLE meetings ADD COLUMN calendar_participants TEXT',
  'ALTER TABLE meeting_series ADD COLUMN title_key TEXT',
  'ALTER TABLE meeting_series ADD COLUMN roster_saved_at TEXT',
  'ALTER TABLE meeting_series ADD COLUMN roster_dismissed_sig TEXT',
  'CREATE INDEX IF NOT EXISTS idx_meeting_series_title_key ON meeting_series(title_key)',
  `CREATE TABLE IF NOT EXISTS series_roster (
    id TEXT PRIMARY KEY,
    series_id TEXT NOT NULL REFERENCES meeting_series(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    email TEXT,
    source TEXT NOT NULL,
    person_id TEXT REFERENCES people(id) ON DELETE SET NULL,
    inactive INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_series_roster_series_id ON series_roster(series_id)',
  'CREATE INDEX IF NOT EXISTS idx_series_roster_person_id ON series_roster(person_id)',
  `CREATE TABLE IF NOT EXISTS meeting_roster_exceptions (
    id TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    roster_id TEXT REFERENCES series_roster(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    email TEXT,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_meeting_roster_exceptions_meeting_id ON meeting_roster_exceptions(meeting_id)',
  `CREATE TABLE IF NOT EXISTS whatsapp_person_links (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    whatsapp_jid TEXT NOT NULL,
    matched_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_whatsapp_person_links_person_id ON whatsapp_person_links(person_id)',
  'CREATE UNIQUE INDEX IF NOT EXISTS uq_whatsapp_person_links_jid ON whatsapp_person_links(whatsapp_jid)',
  `CREATE TABLE IF NOT EXISTS duplicate_reviews (
    id TEXT PRIMARY KEY,
    person_id_a TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    person_id_b TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
  )`,
  'CREATE UNIQUE INDEX IF NOT EXISTS uq_duplicate_reviews_pair ON duplicate_reviews(person_id_a, person_id_b)',
  `CREATE TABLE IF NOT EXISTS person_aliases (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    alias TEXT NOT NULL,
    alias_norm TEXT NOT NULL,
    source TEXT NOT NULL,
    origin TEXT,
    created_at TEXT NOT NULL
  )`,
  'ALTER TABLE person_aliases ADD COLUMN origin TEXT',
  'CREATE INDEX IF NOT EXISTS idx_person_aliases_person_id ON person_aliases(person_id)',
  'CREATE UNIQUE INDEX IF NOT EXISTS uq_person_aliases_alias_norm ON person_aliases(alias_norm)',
  `CREATE TABLE IF NOT EXISTS identity_queue (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    name_norm TEXT NOT NULL,
    source TEXT NOT NULL,
    context TEXT,
    candidate_person_id TEXT REFERENCES people(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_identity_queue_status ON identity_queue(status)',
  'CREATE INDEX IF NOT EXISTS idx_identity_queue_name_norm ON identity_queue(name_norm)',
]

const WHATSAPP_DM_TABLES = [
  'ALTER TABLE people ADD COLUMN capture_whatsapp INTEGER DEFAULT false NOT NULL',
  'ALTER TABLE people ADD COLUMN capture_whatsapp_since TEXT',
  'ALTER TABLE whatsapp_messages ADD COLUMN pinned INTEGER DEFAULT false NOT NULL',
  `CREATE TABLE IF NOT EXISTS whatsapp_dm_messages (
    id TEXT PRIMARY KEY NOT NULL,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    whatsapp_jid TEXT NOT NULL,
    wa_message_id TEXT NOT NULL,
    from_me INTEGER NOT NULL,
    text TEXT NOT NULL,
    ts INTEGER NOT NULL,
    meeting_id TEXT REFERENCES meetings(id) ON DELETE SET NULL,
    pinned INTEGER DEFAULT false NOT NULL,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_whatsapp_dm_messages_person_id ON whatsapp_dm_messages(person_id)',
  'CREATE INDEX IF NOT EXISTS idx_whatsapp_dm_messages_ts ON whatsapp_dm_messages(ts)',
  'CREATE UNIQUE INDEX IF NOT EXISTS uq_whatsapp_dm_messages_msg ON whatsapp_dm_messages(wa_message_id, whatsapp_jid)',
  `CREATE TABLE IF NOT EXISTS whatsapp_dm_summaries (
    id TEXT PRIMARY KEY NOT NULL,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    summary TEXT NOT NULL,
    from_ts INTEGER NOT NULL,
    to_ts INTEGER NOT NULL,
    message_count INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_whatsapp_dm_summaries_person_id ON whatsapp_dm_summaries(person_id)',
  `CREATE TABLE IF NOT EXISTS commitments (
    id TEXT PRIMARY KEY NOT NULL,
    person_id TEXT REFERENCES people(id) ON DELETE CASCADE,
    sender_jid TEXT,
    sender_name TEXT,
    owner TEXT NOT NULL,
    content TEXT NOT NULL,
    due_inferred TEXT,
    source TEXT NOT NULL,
    source_id TEXT,
    source_snippet TEXT,
    status TEXT NOT NULL DEFAULT 'proposed',
    task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_commitments_person_id ON commitments(person_id)',
  'CREATE INDEX IF NOT EXISTS idx_commitments_status ON commitments(status)',
  'CREATE INDEX IF NOT EXISTS idx_commitments_task_id ON commitments(task_id)',
]

/** Applied after relaxCommitmentsPersonId, which rebuilds the table and would drop these. */
const COMMITMENT_SOURCE_COLUMNS = [
  'ALTER TABLE commitments ADD COLUMN source_ts INTEGER',
  'ALTER TABLE commitments ADD COLUMN source_chat_jid TEXT',
  'ALTER TABLE commitments ADD COLUMN source_chat_name TEXT',
  'ALTER TABLE commitments ADD COLUMN source_reason TEXT',
  'CREATE INDEX IF NOT EXISTS idx_commitments_source_ts ON commitments(source_ts)',
]

const PERSON_TRAIT_TABLES = [
  `CREATE TABLE IF NOT EXISTS person_source_scans (
    id TEXT PRIMARY KEY NOT NULL,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    source_kind TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_updated_at TEXT NOT NULL,
    scanned_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_person_source_scans_person_id ON person_source_scans(person_id)',
  'CREATE UNIQUE INDEX IF NOT EXISTS uq_person_source_scans ON person_source_scans(person_id, source_kind, source_id)',
  `CREATE TABLE IF NOT EXISTS person_observations (
    id TEXT PRIMARY KEY NOT NULL,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    claim TEXT NOT NULL,
    quote TEXT,
    source_kind TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_date TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_person_observations_person_id ON person_observations(person_id)',
  `CREATE TABLE IF NOT EXISTS person_traits (
    id TEXT PRIMARY KEY NOT NULL,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    line TEXT NOT NULL,
    reasoning TEXT NOT NULL,
    support_count INTEGER NOT NULL,
    latest_source_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'shown',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_person_traits_person_id ON person_traits(person_id)',
  `CREATE TABLE IF NOT EXISTS person_trait_evidence (
    id TEXT PRIMARY KEY NOT NULL,
    trait_id TEXT NOT NULL REFERENCES person_traits(id) ON DELETE CASCADE,
    observation_id TEXT NOT NULL REFERENCES person_observations(id) ON DELETE CASCADE
  )`,
  'CREATE INDEX IF NOT EXISTS idx_person_trait_evidence_trait_id ON person_trait_evidence(trait_id)',
  'CREATE UNIQUE INDEX IF NOT EXISTS uq_person_trait_evidence_pair ON person_trait_evidence(trait_id, observation_id)',
]

const SLACK_TABLES = [
  `CREATE TABLE IF NOT EXISTS slack_connections (
    id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL UNIQUE,
    team_name TEXT NOT NULL,
    bot_token TEXT NOT NULL,
    bot_user_id TEXT NOT NULL,
    scopes TEXT NOT NULL,
    installed_at TEXT NOT NULL,
    revoked_at TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS slack_channels (
    id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL,
    channel_id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    is_private INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 0,
    fomo_enabled INTEGER NOT NULL DEFAULT 0,
    fomo_threshold INTEGER NOT NULL DEFAULT 10,
    fomo_window_minutes INTEGER NOT NULL DEFAULT 5,
    keywords TEXT NOT NULL DEFAULT '[]',
    last_fomo_alert_at TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_slack_channels_team_id ON slack_channels(team_id)`,
  `CREATE TABLE IF NOT EXISTS slack_messages (
    id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    slack_ts TEXT NOT NULL,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    text TEXT NOT NULL,
    thread_ts TEXT,
    ts INTEGER NOT NULL,
    edited_ts TEXT,
    deleted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS slack_digest_tags (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    day TEXT NOT NULL,
    person_id TEXT,
    message_count INTEGER NOT NULL DEFAULT 0,
    improve_tags TEXT,
    person_tags TEXT,
    tags_version INTEGER NOT NULL DEFAULT 0,
    tags_at TEXT,
    workspace_ids TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_slack_digest_tags_channel_day ON slack_digest_tags(channel_id, day)`,
  `CREATE INDEX IF NOT EXISTS idx_slack_digest_tags_person ON slack_digest_tags(person_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_slack_messages_channel_ts ON slack_messages(channel_id, slack_ts)`,
  `CREATE INDEX IF NOT EXISTS idx_slack_messages_channel_ts ON slack_messages(channel_id, ts)`,
  `CREATE TABLE IF NOT EXISTS slack_members (
    user_id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL,
    real_name TEXT,
    display_name TEXT,
    email TEXT,
    title TEXT,
    is_self INTEGER NOT NULL DEFAULT 0,
    ignored INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
]

const SLACK_COLUMNS: string[] = [
  "ALTER TABLE slack_channels ADD COLUMN kind TEXT NOT NULL DEFAULT 'channel'",
  'ALTER TABLE slack_channels ADD COLUMN member_names TEXT',
  'ALTER TABLE slack_channels ADD COLUMN member_ids TEXT',
  // spec: slack-ec2-sync-whatsapp-parity
  'ALTER TABLE slack_channels ADD COLUMN priority INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE slack_channels ADD COLUMN last_synced_ts TEXT',
  'ALTER TABLE slack_channels ADD COLUMN last_activity_at INTEGER',
  'ALTER TABLE slack_members ADD COLUMN profile_fetched_at TEXT',
  // spec: slack-channel-project-link
  'ALTER TABLE slack_channels ADD COLUMN project_id TEXT',
  "ALTER TABLE slack_channels ADD COLUMN dismissed_project_ids TEXT NOT NULL DEFAULT '[]'",
  'CREATE INDEX IF NOT EXISTS idx_slack_channels_project_id ON slack_channels(project_id)',
]

const TEAMS_TABLES = [
  `CREATE TABLE IF NOT EXISTS teams_chats (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL UNIQUE,
    topic TEXT,
    chat_type TEXT NOT NULL,
    member_names TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1,
    last_message_at INTEGER,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS teams_messages (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    from_name TEXT NOT NULL,
    from_email TEXT,
    text TEXT NOT NULL,
    ts INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_teams_messages_chat_ts ON teams_messages(chat_id, ts)`,
]

/** Cross-domain world model written by the harness indexer. */
const HARNESS_TABLES = [
  `CREATE TABLE IF NOT EXISTS harness_nodes (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    label TEXT NOT NULL,
    summary TEXT,
    attrs TEXT,
    occurred_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_harness_nodes_kind ON harness_nodes(kind)',
  'CREATE INDEX IF NOT EXISTS idx_harness_nodes_occurred_at ON harness_nodes(occurred_at)',
  'CREATE INDEX IF NOT EXISTS idx_harness_nodes_entity_id ON harness_nodes(entity_id)',
  `CREATE TABLE IF NOT EXISTS harness_edges (
    id TEXT PRIMARY KEY NOT NULL,
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    weight REAL NOT NULL DEFAULT 1,
    occurred_at TEXT,
    attrs TEXT,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_harness_edges_from_id ON harness_edges(from_id)',
  'CREATE INDEX IF NOT EXISTS idx_harness_edges_to_id ON harness_edges(to_id)',
  'CREATE INDEX IF NOT EXISTS idx_harness_edges_kind ON harness_edges(kind)',
  `CREATE TABLE IF NOT EXISTS harness_insights (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'info',
    score REAL NOT NULL DEFAULT 0,
    person_id TEXT REFERENCES people(id) ON DELETE CASCADE,
    sources TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    dedupe_key TEXT NOT NULL,
    generated_at TEXT NOT NULL,
    expires_at TEXT,
    notified_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_harness_insights_status ON harness_insights(status)',
  'CREATE INDEX IF NOT EXISTS idx_harness_insights_person_id ON harness_insights(person_id)',
  'CREATE UNIQUE INDEX IF NOT EXISTS uq_harness_insights_dedupe_key ON harness_insights(dedupe_key)',
  `CREATE TABLE IF NOT EXISTS harness_runs (
    id TEXT PRIMARY KEY NOT NULL,
    trigger TEXT NOT NULL,
    lock TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    index_json TEXT,
    detectors_json TEXT,
    created INTEGER NOT NULL DEFAULT 0,
    updated INTEGER NOT NULL DEFAULT 0,
    reopened INTEGER NOT NULL DEFAULT 0,
    retired INTEGER NOT NULL DEFAULT 0,
    woken INTEGER NOT NULL DEFAULT 0,
    pushed INTEGER NOT NULL DEFAULT 0,
    hidden_by_cuts INTEGER NOT NULL DEFAULT 0,
    visible INTEGER NOT NULL DEFAULT 0,
    model TEXT,
    error TEXT
  )`,
  'CREATE INDEX IF NOT EXISTS idx_harness_runs_started_at ON harness_runs(started_at)',
  `CREATE TABLE IF NOT EXISTS harness_mutes (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    entity_node_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  'CREATE UNIQUE INDEX IF NOT EXISTS uq_harness_mutes_pair ON harness_mutes(kind, entity_node_id)',
]

const EMAIL_VOICE_TABLES = [
  `CREATE TABLE IF NOT EXISTS person_email_threads (
    id TEXT PRIMARY KEY NOT NULL,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    gmail_thread_id TEXT NOT NULL,
    account_email TEXT NOT NULL,
    subject TEXT NOT NULL,
    "from" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    date TEXT NOT NULL,
    snippet TEXT,
    message_count INTEGER DEFAULT 1 NOT NULL,
    reply_need TEXT,
    reply_need_at TEXT,
    last_synced_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_person_email_threads_person_id ON person_email_threads(person_id)',
  'CREATE INDEX IF NOT EXISTS idx_person_email_threads_date ON person_email_threads(date)',
  'CREATE UNIQUE INDEX IF NOT EXISTS uq_person_email_threads_thread_person ON person_email_threads(gmail_thread_id, person_id)',
  `CREATE TABLE IF NOT EXISTS voice_recordings (
    id TEXT PRIMARY KEY NOT NULL,
    audio_path TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    transcript_text TEXT,
    analysis_id TEXT REFERENCES meeting_analyses(id) ON DELETE SET NULL,
    meeting_id TEXT REFERENCES meetings(id) ON DELETE SET NULL,
    created_meeting_id TEXT,
    duration INTEGER NOT NULL,
    status TEXT DEFAULT 'uploaded' NOT NULL,
    error TEXT,
    consent_confirmed_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
    diarization_status TEXT DEFAULT 'skipped' NOT NULL,
    diarization_error TEXT,
    source TEXT DEFAULT 'live' NOT NULL,
    matched_automatically INTEGER DEFAULT 0 NOT NULL,
    speaker_prompt_sent_at TEXT
  )`,
  'ALTER TABLE voice_recordings ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL',
  "ALTER TABLE voice_recordings ADD COLUMN diarization_status TEXT DEFAULT 'skipped' NOT NULL",
  'ALTER TABLE voice_recordings ADD COLUMN diarization_error TEXT',
  "ALTER TABLE voice_recordings ADD COLUMN source TEXT DEFAULT 'live' NOT NULL",
  'ALTER TABLE voice_recordings ADD COLUMN matched_automatically INTEGER DEFAULT 0 NOT NULL',
  'ALTER TABLE voice_recordings ADD COLUMN speaker_prompt_sent_at TEXT',
  'CREATE INDEX IF NOT EXISTS idx_voice_recordings_meeting_id ON voice_recordings(meeting_id)',
  'CREATE INDEX IF NOT EXISTS idx_voice_recordings_project_id ON voice_recordings(project_id)',
  'CREATE INDEX IF NOT EXISTS idx_voice_recordings_analysis_id ON voice_recordings(analysis_id)',
  'CREATE INDEX IF NOT EXISTS idx_voice_recordings_created_at ON voice_recordings(created_at)',
  `CREATE TABLE IF NOT EXISTS voice_recording_people (
    recording_id TEXT NOT NULL REFERENCES voice_recordings(id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    matched_automatically INTEGER DEFAULT 0 NOT NULL,
    confidence REAL,
    added_by_speaker INTEGER DEFAULT 0 NOT NULL
  )`,
  'ALTER TABLE voice_recording_people ADD COLUMN matched_automatically INTEGER DEFAULT 0 NOT NULL',
  'ALTER TABLE voice_recording_people ADD COLUMN confidence REAL',
  'ALTER TABLE voice_recording_people ADD COLUMN added_by_speaker INTEGER DEFAULT 0 NOT NULL',
  'CREATE INDEX IF NOT EXISTS idx_voice_recording_people_recording_id ON voice_recording_people(recording_id)',
  'CREATE INDEX IF NOT EXISTS idx_voice_recording_people_person_id ON voice_recording_people(person_id)',
  'CREATE UNIQUE INDEX IF NOT EXISTS uq_voice_recording_people_pair ON voice_recording_people(recording_id, person_id)',
  `CREATE TABLE IF NOT EXISTS voice_transcript_segments (
    id TEXT PRIMARY KEY NOT NULL,
    recording_id TEXT NOT NULL REFERENCES voice_recordings(id) ON DELETE CASCADE,
    speaker_label TEXT NOT NULL,
    start_ms INTEGER NOT NULL,
    end_ms INTEGER NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_voice_transcript_segments_recording_id ON voice_transcript_segments(recording_id)',
  `CREATE TABLE IF NOT EXISTS voice_speaker_identities (
    id TEXT PRIMARY KEY NOT NULL,
    recording_id TEXT NOT NULL REFERENCES voice_recordings(id) ON DELETE CASCADE,
    speaker_label TEXT NOT NULL,
    person_id TEXT REFERENCES people(id) ON DELETE CASCADE,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_voice_speaker_identities_recording_id ON voice_speaker_identities(recording_id)',
  'CREATE UNIQUE INDEX IF NOT EXISTS uq_voice_speaker_identities_speaker ON voice_speaker_identities(recording_id, speaker_label)',
  `CREATE TABLE IF NOT EXISTS voice_prints (
    id TEXT PRIMARY KEY NOT NULL,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    embedding TEXT NOT NULL,
    sample_audio_path TEXT,
    model TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_voice_prints_person_id ON voice_prints(person_id)',
  'CREATE UNIQUE INDEX IF NOT EXISTS uq_voice_prints_person_id ON voice_prints(person_id)',
]

const PEOPLE_COLUMNS = [
  'ALTER TABLE people ADD COLUMN phone TEXT',
  'ALTER TABLE people ADD COLUMN company TEXT',
  'ALTER TABLE people ADD COLUMN job_title TEXT',
  'ALTER TABLE people ADD COLUMN linkedin TEXT',
  'ALTER TABLE people ADD COLUMN tags TEXT',
  'ALTER TABLE people ADD COLUMN expert_in TEXT',
  'ALTER TABLE people ADD COLUMN last_contact TEXT',
  'ALTER TABLE people ADD COLUMN goal TEXT',
  'ALTER TABLE people ADD COLUMN contact_frequency_days INTEGER',
  'ALTER TABLE people ADD COLUMN notes TEXT',
  "ALTER TABLE people ADD COLUMN status TEXT NOT NULL DEFAULT 'confirmed'",
  "ALTER TABLE people ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'",
  'ALTER TABLE people ADD COLUMN notion_page_id TEXT',
  'ALTER TABLE people ADD COLUMN company_id TEXT',
  'CREATE INDEX IF NOT EXISTS idx_people_status ON people(status)',
  'CREATE INDEX IF NOT EXISTS idx_people_notion_page_id ON people(notion_page_id)',
  'CREATE INDEX IF NOT EXISTS idx_people_company_id ON people(company_id)',
]

/** Contact relationship graph — identities, Notion projects/companies/notes, M2M edges. */
const CONTACT_GRAPH_TABLES = [
  `CREATE TABLE IF NOT EXISTS person_external_ids (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    account_key TEXT NOT NULL,
    external_id TEXT NOT NULL,
    display_name TEXT,
    raw TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_person_external_ids_person_id ON person_external_ids(person_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_person_external_ids_provider_account_external ON person_external_ids(provider, account_key, external_id)`,
  // Backfill legacy people.notion_page_id → person_external_ids (idempotent via unique index)
  `INSERT OR IGNORE INTO person_external_ids (id, person_id, provider, account_key, external_id, display_name, raw, created_at, updated_at)
    SELECT 'pext_legacy_' || id, id, 'notion', 'legacy', notion_page_id, name, NULL, created_at, created_at
    FROM people WHERE notion_page_id IS NOT NULL AND TRIM(notion_page_id) != ''`,
  'ALTER TABLE companies ADD COLUMN notion_page_id TEXT',
  'CREATE INDEX IF NOT EXISTS idx_companies_notion_page_id ON companies(notion_page_id)',
  'ALTER TABLE projects ADD COLUMN notion_page_id TEXT',
  'ALTER TABLE projects ADD COLUMN company_id TEXT',
  "ALTER TABLE projects ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'",
  'ALTER TABLE projects ADD COLUMN standing_brief TEXT',
  'ALTER TABLE projects ADD COLUMN standing_brief_at TEXT',
  'CREATE INDEX IF NOT EXISTS idx_projects_notion_page_id ON projects(notion_page_id)',
  'CREATE INDEX IF NOT EXISTS idx_projects_company_id ON projects(company_id)',
  `CREATE TABLE IF NOT EXISTS project_people (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_people_project_id ON project_people(project_id)`,
  `CREATE INDEX IF NOT EXISTS idx_project_people_person_id ON project_people(person_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_project_people_pair ON project_people(project_id, person_id)`,
  `CREATE TABLE IF NOT EXISTS meeting_notes (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    date TEXT,
    snippet TEXT,
    notion_url TEXT,
    notion_page_id TEXT,
    meeting_id TEXT REFERENCES meetings(id) ON DELETE SET NULL,
    notion_account TEXT,
    notion_db TEXT,
    source TEXT NOT NULL DEFAULT 'notion',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_meeting_notes_notion_page_id ON meeting_notes(notion_page_id)`,
  `CREATE INDEX IF NOT EXISTS idx_meeting_notes_meeting_id ON meeting_notes(meeting_id)`,
  `CREATE INDEX IF NOT EXISTS idx_meeting_notes_date ON meeting_notes(date)`,
  'ALTER TABLE meeting_notes ADD COLUMN body_text TEXT',
  'ALTER TABLE meeting_notes ADD COLUMN body_synced_at TEXT',
  'ALTER TABLE meeting_notes ADD COLUMN notion_last_edited_at TEXT',
  'ALTER TABLE meeting_notes ADD COLUMN source_kind TEXT',
  'ALTER TABLE meeting_notes ADD COLUMN source_block_id TEXT',
  'ALTER TABLE meeting_notes ADD COLUMN transcript_text TEXT',
  `CREATE TABLE IF NOT EXISTS meeting_note_people (
    meeting_note_id TEXT NOT NULL REFERENCES meeting_notes(id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_meeting_note_people_note_id ON meeting_note_people(meeting_note_id)`,
  `CREATE INDEX IF NOT EXISTS idx_meeting_note_people_person_id ON meeting_note_people(person_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_meeting_note_people_pair ON meeting_note_people(meeting_note_id, person_id)`,
  `CREATE TABLE IF NOT EXISTS meeting_note_projects (
    meeting_note_id TEXT NOT NULL REFERENCES meeting_notes(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_meeting_note_projects_note_id ON meeting_note_projects(meeting_note_id)`,
  `CREATE INDEX IF NOT EXISTS idx_meeting_note_projects_project_id ON meeting_note_projects(project_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_meeting_note_projects_pair ON meeting_note_projects(meeting_note_id, project_id)`,
]

const TASKS_COLUMNS = [
  "ALTER TABLE tasks ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'",
  'ALTER TABLE tasks ADD COLUMN notion_page_id TEXT',
  'ALTER TABLE tasks ADD COLUMN notion_account TEXT',
  'ALTER TABLE tasks ADD COLUMN notion_db TEXT',
  'ALTER TABLE tasks ADD COLUMN workspace_id TEXT',
  "ALTER TABLE tasks ADD COLUMN status TEXT NOT NULL DEFAULT 'not_started'",
  'ALTER TABLE tasks ADD COLUMN notion_status_raw TEXT',
  // Backfill status from the existing boolean for rows created before this column.
  // Idempotent: only touches rows still at the default that are already marked done.
  "UPDATE tasks SET status = 'done' WHERE done = 1 AND status = 'not_started'",
  'CREATE INDEX IF NOT EXISTS idx_tasks_notion_page_id ON tasks(notion_page_id)',
  'CREATE INDEX IF NOT EXISTS idx_tasks_workspace_id ON tasks(workspace_id)',
]

/**
 * Sub-world + sync switch on tasks, and the per-destination push default. Each backfill runs only
 * in the call that actually creates its column, so it never overrides a later choice in settings.
 */
const TASK_SYNC_COLUMNS: Array<{ add: string; backfill: string[] }> = [
  {
    add: 'ALTER TABLE tasks ADD COLUMN sub_world_id TEXT',
    backfill: [],
  },
  {
    add: 'ALTER TABLE tasks ADD COLUMN sync_to_notion INTEGER NOT NULL DEFAULT 0',
    backfill: ['UPDATE tasks SET sync_to_notion = 1 WHERE notion_page_id IS NOT NULL'],
  },
  {
    add: 'ALTER TABLE workspaces ADD COLUMN push_default INTEGER NOT NULL DEFAULT 0',
    // Today every workspace with a linked database pushes on create; keep that until the owner opts out.
    backfill: [
      'UPDATE workspaces SET push_default = 1 WHERE id IN (SELECT workspace_id FROM workspace_notion_databases)',
    ],
  },
]

const TASK_SYNC_INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_tasks_sub_world_id ON tasks(sub_world_id)',
]

const TASK_UPDATES_TABLE = [
  `CREATE TABLE IF NOT EXISTS task_updates (
    id TEXT PRIMARY KEY NOT NULL,
    task_id TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON UPDATE no action ON DELETE cascade
  )`,
  'CREATE INDEX IF NOT EXISTS idx_task_updates_task_id ON task_updates(task_id)',
]

const WORKSPACE_NOTION_DATABASES_TABLE = [
  `CREATE TABLE IF NOT EXISTS workspace_notion_databases (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    notion_database_id TEXT NOT NULL,
    notion_database_name TEXT,
    account_label TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_workspace_notion_databases_workspace_id ON workspace_notion_databases(workspace_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_workspace_notion_databases_notion_database_id ON workspace_notion_databases(notion_database_id)`,
]

const WORKSPACE_NOTION_DATABASES_COLUMNS = [
  'ALTER TABLE workspace_notion_databases ADD COLUMN account_label TEXT',
]

const PEOPLE_NOTION_SOURCES_TABLE = [
  `CREATE TABLE IF NOT EXISTS people_notion_sources (
    id TEXT PRIMARY KEY,
    account_label TEXT NOT NULL,
    notion_database_id TEXT NOT NULL,
    notion_database_name TEXT,
    phone_property_name TEXT,
    role_property_name TEXT,
    company_property_name TEXT,
    linkedin_property_name TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_people_notion_sources_notion_database_id ON people_notion_sources(notion_database_id)`,
]

// Idempotent ALTERs for a table created before the field-mapping columns existed.
const PEOPLE_NOTION_SOURCES_COLUMNS = [
  'ALTER TABLE people_notion_sources ADD COLUMN phone_property_name TEXT',
  'ALTER TABLE people_notion_sources ADD COLUMN role_property_name TEXT',
  'ALTER TABLE people_notion_sources ADD COLUMN company_property_name TEXT',
  'ALTER TABLE people_notion_sources ADD COLUMN linkedin_property_name TEXT',
]

const NOTION_STATUS_OVERRIDES_TABLE = [
  `CREATE TABLE IF NOT EXISTS notion_status_overrides (
    id TEXT PRIMARY KEY,
    raw_label TEXT NOT NULL,
    canonical_status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_notion_status_overrides_raw_label ON notion_status_overrides(raw_label)`,
]

const NOTION_FIELD_BASELINES_TABLE = [
  `CREATE TABLE IF NOT EXISTS notion_field_baselines (
    id TEXT PRIMARY KEY NOT NULL,
    entity TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    field TEXT NOT NULL,
    baseline_value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_notion_field_baselines_entity_field ON notion_field_baselines(entity, entity_id, field)`,
]

const BACKUP_RUNS_TABLE = [
  `CREATE TABLE IF NOT EXISTS backup_runs (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL,
    size_bytes INTEGER,
    sha256 TEXT,
    drive_file_id TEXT,
    error TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_backup_runs_kind_started ON backup_runs(kind, started_at)`,
]

const WORKSPACES_TABLE = [
  `CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT DEFAULT '#2dd4bf',
    notion_account_label TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
]

/** Seeded once with stable ids so re-running the bootstrap never duplicates them. */
const DEFAULT_WORKSPACES = [
  { id: 'ws_alpir_consulting', name: 'Alpir Consulting', color: '#2dd4bf' },
  { id: 'ws_dragontail', name: 'Dragontail', color: '#fb7185' },
  { id: 'ws_daz', name: 'DAZ', color: '#38bdf8' },
  { id: 'ws_personal', name: 'פרטי', color: '#b847e8' },
]

const WORKSPACES_SEED = DEFAULT_WORKSPACES.map(
  (w) =>
    `INSERT OR IGNORE INTO workspaces (id, name, color, notion_account_label, created_at, updated_at)
     VALUES ('${w.id}', '${w.name}', '${w.color}', NULL,
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
)

const WORKSPACES_COLUMNS = [
  'ALTER TABLE workspaces ADD COLUMN kind TEXT',
  'ALTER TABLE workspaces ADD COLUMN description TEXT',
  'ALTER TABLE workspaces ADD COLUMN parent_id TEXT',
]

const WORLD_SCOPE_COLUMNS = [
  'ALTER TABLE projects ADD COLUMN workspace_id TEXT',
  'ALTER TABLE projects ADD COLUMN workspace_source TEXT',
  'ALTER TABLE meetings ADD COLUMN workspace_id TEXT',
  'ALTER TABLE meetings ADD COLUMN workspace_source TEXT',
  'ALTER TABLE meeting_series ADD COLUMN workspace_id TEXT',
]

const WORLD_SCOPE_INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_workspaces_parent_id ON workspaces(parent_id)',
  'CREATE INDEX IF NOT EXISTS idx_projects_workspace_id ON projects(workspace_id)',
  'CREATE INDEX IF NOT EXISTS idx_meetings_workspace_id ON meetings(workspace_id)',
  'CREATE INDEX IF NOT EXISTS idx_meeting_series_workspace_id ON meeting_series(workspace_id)',
]

/** Classifies the seeded workspaces once; never touches a kind the owner already set. */
const DEFAULT_WORKSPACE_KINDS: Array<{ id: string; kind: string }> = [
  { id: 'ws_alpir_consulting', kind: 'own_company' },
  { id: 'ws_dragontail', kind: 'employer' },
  { id: 'ws_daz', kind: 'own_company' },
  { id: 'ws_personal', kind: 'personal' },
]

const WORKSPACES_KIND_SEED = DEFAULT_WORKSPACE_KINDS.map(
  (w) => `UPDATE workspaces SET kind = '${w.kind}' WHERE id = '${w.id}' AND kind IS NULL`,
)

/** Table-level FKs in drizzle-kit's own form, so `db:push` sees no diff and does not rebuild the table. */
const PERSON_WORKSPACES_TABLE = [
  `CREATE TABLE IF NOT EXISTS person_workspaces (
    id TEXT PRIMARY KEY NOT NULL,
    person_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    relationship_type TEXT NOT NULL,
    reports_to_person_id TEXT,
    notes TEXT,
    title TEXT,
    location TEXT,
    employment_type TEXT,
    stakeholder_notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (person_id) REFERENCES people(id) ON UPDATE no action ON DELETE cascade,
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON UPDATE no action ON DELETE cascade,
    FOREIGN KEY (reports_to_person_id) REFERENCES people(id) ON UPDATE no action ON DELETE set null
  )`,
  `ALTER TABLE person_workspaces ADD COLUMN title TEXT`,
  `ALTER TABLE person_workspaces ADD COLUMN location TEXT`,
  `ALTER TABLE person_workspaces ADD COLUMN employment_type TEXT`,
  `ALTER TABLE person_workspaces ADD COLUMN stakeholder_notes TEXT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_person_workspaces_pair ON person_workspaces(person_id, workspace_id)`,
  `CREATE INDEX IF NOT EXISTS idx_person_workspaces_workspace_id ON person_workspaces(workspace_id)`,
  `CREATE INDEX IF NOT EXISTS idx_person_workspaces_person_id ON person_workspaces(person_id)`,
]

const FEED_TABLES = [
  `CREATE TABLE IF NOT EXISTS feed_sources (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    category TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS feed_items (
    id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL REFERENCES feed_sources(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    link TEXT NOT NULL,
    summary TEXT,
    published_at TEXT NOT NULL,
    tags TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS feed_digests (
    id TEXT PRIMARY KEY,
    tldr TEXT NOT NULL,
    watch TEXT NOT NULL,
    item_count INTEGER NOT NULL,
    generated_at TEXT NOT NULL
  )`,
]

const READING_LIST_TABLE = [
  `CREATE TABLE IF NOT EXISTS reading_list_items (
    id TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    note TEXT,
    status TEXT NOT NULL DEFAULT 'unread',
    created_at TEXT NOT NULL,
    read_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_reading_list_items_status ON reading_list_items(status)`,
  `CREATE INDEX IF NOT EXISTS idx_reading_list_items_created_at ON reading_list_items(created_at)`,
]

const FACTS_TABLE = [
  `CREATE TABLE IF NOT EXISTS facts (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'conversation',
    created_at TEXT NOT NULL
  )`,
]
const MEMORY_TABLES = [
  `CREATE TABLE IF NOT EXISTS hugo_instructions (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS memories (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'memory',
    source TEXT NOT NULL DEFAULT 'manual',
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_memories_kind ON memories(kind)`,
  `CREATE INDEX IF NOT EXISTS idx_memories_pinned ON memories(pinned, updated_at)`,
  `CREATE TABLE IF NOT EXISTS memory_links (
    id TEXT PRIMARY KEY,
    memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    entity_kind TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    origin TEXT NOT NULL DEFAULT 'manual',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_memory_links_entity ON memory_links(entity_kind, entity_id)`,
  `CREATE INDEX IF NOT EXISTS idx_memory_links_memory ON memory_links(memory_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_memory_links_triple ON memory_links(memory_id, entity_kind, entity_id)`,
  `CREATE TABLE IF NOT EXISTS agent_feedback (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    feedback TEXT NOT NULL,
    channel TEXT,
    suggested_rule TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    memory_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_agent_feedback_agent ON agent_feedback(agent_id, status)`,
  `CREATE TABLE IF NOT EXISTS workspace_calendars (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    calendar_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_workspace_calendars_calendar ON workspace_calendars(calendar_id)`,
  `CREATE TABLE IF NOT EXISTS agent_episodes (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    trigger TEXT NOT NULL,
    summary TEXT NOT NULL,
    anchors TEXT,
    insight_ids TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_agent_episodes_created ON agent_episodes(created_at)`,
  `CREATE TABLE IF NOT EXISTS owner_profile (
    id TEXT PRIMARY KEY,
    roles TEXT,
    priorities TEXT,
    principles TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS user_settings (
    id TEXT PRIMARY KEY,
    agent_calendar_ids TEXT,
    updated_at TEXT NOT NULL
  )`,
]
const CHAT_MESSAGES_TABLE = [
  `CREATE TABLE IF NOT EXISTS chat_messages (
    id TEXT PRIMARY KEY,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'web',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_chat_messages_created_at ON chat_messages(created_at)`,
]
const AGENT_TABLES = [
  `CREATE TABLE IF NOT EXISTS agent_threads (
    agent_id TEXT PRIMARY KEY,
    cursor_agent_id TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS agent_messages (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_agent_messages_agent_id ON agent_messages(agent_id)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_messages_agent_created ON agent_messages(agent_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_chat_messages_created_at ON chat_messages(created_at)`,
]
const HEALTH_TABLE = [
  `CREATE TABLE IF NOT EXISTS health_metrics (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    value TEXT NOT NULL,
    at TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'manual',
    created_at TEXT NOT NULL
  )`,
]
const TIER1_QA_TABLES = [
  `CREATE TABLE IF NOT EXISTS tier1_qa_snapshots (
    id TEXT PRIMARY KEY,
    snapshot_date TEXT NOT NULL UNIQUE,
    tests_snapshot TEXT NOT NULL,
    bugs_snapshot TEXT NOT NULL,
    summary_stats TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
]
const NOTION_RELEASE_TABLES = [
  `CREATE TABLE IF NOT EXISTS notion_release_seen (
    page_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    title TEXT NOT NULL DEFAULT '',
    message TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    sent_at TEXT
  )`,
]
const FINANCE_TABLES = [
  `CREATE TABLE IF NOT EXISTS finance_trades (
    id TEXT PRIMARY KEY,
    symbol TEXT NOT NULL,
    direction TEXT NOT NULL,
    quantity TEXT NOT NULL,
    price TEXT NOT NULL,
    commission TEXT,
    currency TEXT NOT NULL DEFAULT 'USD',
    trade_date TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'ibkr_email',
    raw_email_id TEXT,
    description TEXT,
    email_subject TEXT,
    action_type TEXT NOT NULL DEFAULT 'trade',
    account TEXT,
    source_detail TEXT,
    notion_page_id TEXT,
    imported_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_finance_trades_notion_page_id ON finance_trades(notion_page_id)`,
  `CREATE TABLE IF NOT EXISTS finance_transactions (
    id TEXT PRIMARY KEY,
    amount TEXT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'ILS',
    direction TEXT NOT NULL,
    category TEXT,
    description TEXT,
    transaction_date TEXT NOT NULL,
    source TEXT NOT NULL,
    raw_data TEXT,
    created_at TEXT NOT NULL
  )`,
]

const FINANCE_TRADES_COLUMNS = [
  'ALTER TABLE finance_trades ADD COLUMN email_subject TEXT',
  "ALTER TABLE finance_trades ADD COLUMN action_type TEXT NOT NULL DEFAULT 'trade'",
  'ALTER TABLE finance_trades ADD COLUMN account TEXT',
  'ALTER TABLE finance_trades ADD COLUMN source_detail TEXT',
  'ALTER TABLE finance_trades ADD COLUMN notion_page_id TEXT',
  'ALTER TABLE finance_trades ADD COLUMN imported_at TEXT',
]

const FINANCE_TRANSACTIONS_COLUMNS = [
  'ALTER TABLE finance_transactions ADD COLUMN bank_account_id TEXT',
  'ALTER TABLE finance_transactions ADD COLUMN dedupe_key TEXT',
  'ALTER TABLE finance_transactions ADD COLUMN installment_info TEXT',
  'ALTER TABLE finance_transactions ADD COLUMN txn_status TEXT',
  'CREATE INDEX IF NOT EXISTS idx_finance_transactions_bank_account_id ON finance_transactions(bank_account_id)',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_transactions_dedupe_key ON finance_transactions(dedupe_key)',
]

const FINANCE_CATEGORY_RULES_TABLE = [
  `CREATE TABLE IF NOT EXISTS finance_category_rules (
    id TEXT PRIMARY KEY,
    pattern TEXT NOT NULL,
    category TEXT NOT NULL,
    direction TEXT,
    created_by TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_finance_category_rules_pattern ON finance_category_rules(pattern)`,
]

const FINANCE_CUSTOM_CATEGORIES_TABLE = [
  `CREATE TABLE IF NOT EXISTS finance_custom_categories (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#647399',
    kind TEXT NOT NULL DEFAULT 'expense',
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_finance_custom_categories_label ON finance_custom_categories(label)`,
]

const FINANCE_INSIGHT_NARRATIVES_TABLE = [
  `CREATE TABLE IF NOT EXISTS finance_insight_narratives (
    id TEXT PRIMARY KEY,
    scope_key TEXT NOT NULL,
    input_hash TEXT NOT NULL,
    model TEXT,
    content TEXT NOT NULL,
    generated_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_finance_insight_narratives_scope_hash ON finance_insight_narratives(scope_key, input_hash)`,
]

// Personal CFO Module Tables
const FINANCE_DEBTS_TABLE = [
  `CREATE TABLE IF NOT EXISTS finance_debts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    balance TEXT NOT NULL,
    apr TEXT NOT NULL,
    min_payment TEXT NOT NULL,
    debt_type TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_finance_debts_user_id ON finance_debts(user_id)`,
]

const FINANCE_PENSION_POLICIES_TABLE = [
  `CREATE TABLE IF NOT EXISTS finance_pension_policies (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    policy_type TEXT NOT NULL,
    balance TEXT NOT NULL,
    deposit_fee_pct TEXT NOT NULL,
    accum_fee_pct TEXT NOT NULL,
    monthly_deposit TEXT NOT NULL,
    retirement_age INTEGER NOT NULL DEFAULT 67,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_finance_pension_policies_user_id ON finance_pension_policies(user_id)`,
]

const FINANCE_CFO_REPORTS_TABLE = [
  `CREATE TABLE IF NOT EXISTS finance_cfo_reports (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    report_month TEXT NOT NULL,
    scope_key TEXT NOT NULL,
    input_hash TEXT NOT NULL,
    report_json TEXT NOT NULL,
    model TEXT,
    generated_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_finance_cfo_reports_user_id ON finance_cfo_reports(user_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_finance_cfo_reports_scope_hash ON finance_cfo_reports(user_id, scope_key, input_hash)`,
]

const BANK_TABLES = [
  `CREATE TABLE IF NOT EXISTS bank_connections (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    display_name TEXT NOT NULL,
    credentials_encrypted TEXT NOT NULL,
    credentials_iv TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    last_sync_at TEXT,
    last_error TEXT,
    last_error_type TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_bank_connections_provider ON bank_connections(provider)`,
  `CREATE TABLE IF NOT EXISTS bank_accounts (
    id TEXT PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES bank_connections(id) ON DELETE CASCADE,
    account_number TEXT NOT NULL,
    account_type TEXT NOT NULL,
    balance TEXT,
    balance_currency TEXT NOT NULL DEFAULT 'ILS',
    balance_updated_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_bank_accounts_connection_id ON bank_accounts(connection_id)`,
]

const WORK_CONNECTORS_TABLES = [
  `CREATE TABLE IF NOT EXISTS sso_connections (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    label TEXT NOT NULL,
    state_encrypted TEXT NOT NULL,
    state_iv TEXT NOT NULL,
    token_expires_at TEXT,
    realm_id TEXT,
    scopes TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    last_refresh_at TEXT,
    last_refresh_ok INTEGER,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sso_connections_provider ON sso_connections(provider)`,
  `CREATE TABLE IF NOT EXISTS outlook_calendar_snapshot (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL,
    subject TEXT,
    start_at TEXT,
    end_at TEXT,
    is_all_day INTEGER,
    location TEXT,
    organizer TEXT,
    response_status TEXT,
    web_link TEXT,
    raw TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_outlook_cal_event ON outlook_calendar_snapshot(event_id)`,
  `CREATE INDEX IF NOT EXISTS idx_outlook_cal_start ON outlook_calendar_snapshot(start_at)`,
  `CREATE TABLE IF NOT EXISTS connector_write_actions (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    summary TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    confirmed_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_connector_write_actions_status ON connector_write_actions(status)`,
]

const PUSH_SUBSCRIPTIONS_TABLE = [
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_push_subscriptions_endpoint ON push_subscriptions(endpoint)`,
]

const EXPO_PUSH_TOKENS_TABLE = [
  `CREATE TABLE IF NOT EXISTS expo_push_tokens (
    id TEXT PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  )`,
]

const FCM_PUSH_TOKENS_TABLE = [
  `CREATE TABLE IF NOT EXISTS fcm_push_tokens (
    id TEXT PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    platform TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
]

const PUSH_DELIVERY_LOG_TABLE = [
  `CREATE TABLE IF NOT EXISTS push_delivery_log (
    id TEXT PRIMARY KEY,
    ticket_id TEXT,
    provider TEXT NOT NULL DEFAULT 'expo',
    provider_message_id TEXT,
    token TEXT NOT NULL,
    status TEXT NOT NULL,
    error_code TEXT,
    message TEXT,
    sent_at TEXT NOT NULL,
    checked_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_push_delivery_log_status ON push_delivery_log(status, sent_at)`,
]

const PUSH_DELIVERY_LOG_COLUMNS = [
  `ALTER TABLE push_delivery_log ADD COLUMN provider TEXT NOT NULL DEFAULT 'expo'`,
  `ALTER TABLE push_delivery_log ADD COLUMN provider_message_id TEXT`,
]

const NOTIFICATIONS_TABLE = [
  `CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    url TEXT NOT NULL,
    type TEXT NOT NULL,
    read_at TEXT,
    archived_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(read_at, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_inbox ON notifications(archived_at, created_at)`,
]

const NOTIFICATIONS_COLUMNS = [
  'ALTER TABLE notifications ADD COLUMN archived_at TEXT',
]

const WHATSAPP_TABLES = [
  `CREATE TABLE IF NOT EXISTS whatsapp_labels (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    summary_times TEXT NOT NULL DEFAULT '[]',
    aggregate_summaries INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS whatsapp_groups (
    id TEXT PRIMARY KEY,
    jid TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    label_id TEXT REFERENCES whatsapp_labels(id) ON DELETE SET NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    fomo_enabled INTEGER NOT NULL DEFAULT 0,
    fomo_threshold INTEGER NOT NULL DEFAULT 5,
    fomo_window_minutes INTEGER NOT NULL DEFAULT 5,
    summary_times TEXT,
    keywords TEXT NOT NULL DEFAULT '[]',
    last_fomo_alert_at TEXT,
    priority INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS whatsapp_messages (
    id TEXT PRIMARY KEY,
    group_jid TEXT NOT NULL,
    wa_message_id TEXT NOT NULL,
    sender TEXT NOT NULL,
    sender_name TEXT NOT NULL,
    text TEXT NOT NULL,
    ts INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_group_ts ON whatsapp_messages(group_jid, ts)`,
  `CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_ts ON whatsapp_messages(ts)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_whatsapp_messages_group_msg ON whatsapp_messages(group_jid, wa_message_id)`,
]

const WHATSAPP_GROUPS_COLUMNS = [
  'ALTER TABLE whatsapp_groups ADD COLUMN priority INTEGER NOT NULL DEFAULT 0',
]

const WHATSAPP_LABELS_COLUMNS = [
  'ALTER TABLE whatsapp_labels ADD COLUMN aggregate_summaries INTEGER NOT NULL DEFAULT 0',
]

const AGENT_TRIGGERS_TABLE = [
  // Deprecated in favour of agent_schedules — kept so a rollback has its data.
  `CREATE TABLE IF NOT EXISTS agent_triggers (
    agent_id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0,
    schedule_times TEXT NOT NULL DEFAULT '[]',
    trigger_message TEXT,
    last_run_at TEXT,
    last_run_status TEXT,
    last_run_error TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS agent_schedules (
    agent_id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0,
    schedule_times TEXT NOT NULL DEFAULT '[]',
    trigger_message TEXT,
    last_run_at TEXT,
    last_run_status TEXT,
    last_run_error TEXT,
    updated_at TEXT NOT NULL
  )`,
  // Additive column — wrapped in try/catch so re-running is safe on existing DBs
  `ALTER TABLE agent_schedules ADD COLUMN schedule_day_offsets TEXT NOT NULL DEFAULT '{}'`,
]

const NOTIFICATION_PREFERENCES_TABLE = [
  `CREATE TABLE IF NOT EXISTS notification_preferences (
    type_id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 1,
    channel_whatsapp INTEGER NOT NULL DEFAULT 1,
    channel_push INTEGER NOT NULL DEFAULT 1,
    channel_telegram INTEGER NOT NULL DEFAULT 1,
    schedule_times TEXT,
    last_sent_at TEXT,
    agent_id TEXT,
    trigger_message TEXT,
    updated_at TEXT NOT NULL
  )`,
]

const USER_SETTINGS_COLUMNS = [
  'ALTER TABLE user_settings ADD COLUMN agent_display_names TEXT',
  'ALTER TABLE user_settings ADD COLUMN business_profile TEXT',
  'ALTER TABLE user_settings ADD COLUMN agent_schedules_migrated_at TEXT',
  'ALTER TABLE user_settings ADD COLUMN memory_links_backfilled_at TEXT',
  'ALTER TABLE user_settings ADD COLUMN memory_distilled_at TEXT',
  'ALTER TABLE user_settings ADD COLUMN harness_indexed_at TEXT',
  'ALTER TABLE user_settings ADD COLUMN harness_reasoned_at TEXT',
  'ALTER TABLE user_settings ADD COLUMN world_scope_backfilled_at TEXT',
  'ALTER TABLE user_settings ADD COLUMN dashboard_prefs TEXT',
  'ALTER TABLE user_settings ADD COLUMN list_sort_prefs TEXT',
  'ALTER TABLE user_settings ADD COLUMN layout_prefs TEXT',
  'ALTER TABLE user_settings ADD COLUMN auto_create_action_item_tasks INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE user_settings ADD COLUMN whatsapp_daily_digest_prompt TEXT',
  'ALTER TABLE user_settings ADD COLUMN whatsapp_group_commitment_scan_cursor TEXT',
  'ALTER TABLE user_settings ADD COLUMN whatsapp_self_jid TEXT',
]

const AGENT_RUNTIME_TABLES = [
  `CREATE TABLE IF NOT EXISTS agent_run_logs (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    priority TEXT NOT NULL,
    status TEXT NOT NULL,
    finish_reason TEXT,
    block_reason TEXT,
    tools_called TEXT NOT NULL DEFAULT '[]',
    gemini_calls INTEGER NOT NULL DEFAULT 0,
    queue_wait_ms INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 1,
    model_tier TEXT NOT NULL DEFAULT 'flash',
    cache_hit INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    reply_chars INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_agent_run_logs_run_id ON agent_run_logs(run_id)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_run_logs_agent_id ON agent_run_logs(agent_id)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_run_logs_status ON agent_run_logs(status)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_run_logs_created_at ON agent_run_logs(created_at)`,
  `CREATE TABLE IF NOT EXISTS agent_jobs (
    id TEXT PRIMARY KEY,
    dedupe_key TEXT NOT NULL,
    channel TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    next_run_at TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    completed_at TEXT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_jobs_dedupe_key ON agent_jobs(dedupe_key)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_jobs_status ON agent_jobs(status)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_jobs_next_run_at ON agent_jobs(next_run_at)`,
  `CREATE TABLE IF NOT EXISTS agent_cache (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT '{}',
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_agent_cache_expires_at ON agent_cache(expires_at)`,
]

const NOTIFICATION_PREFERENCES_COLUMNS = [
  'ALTER TABLE notification_preferences ADD COLUMN agent_id TEXT',
  'ALTER TABLE notification_preferences ADD COLUMN trigger_message TEXT',
]

const GOOGLE_CONNECTIONS_TABLE = [
  `CREATE TABLE IF NOT EXISTS google_connections (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL DEFAULT 'default',
    provider TEXT NOT NULL DEFAULT 'google',
    calendar_email TEXT NOT NULL,
    access_token TEXT,
    refresh_token TEXT NOT NULL,
    token_expires_at TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_google_connections_email ON google_connections(calendar_email)`,
]

const VAT_ENTRIES_TABLE = [
  `CREATE TABLE IF NOT EXISTS vat_entries (
    id TEXT PRIMARY KEY,
    year INTEGER NOT NULL,
    period INTEGER NOT NULL,
    tax_code TEXT NOT NULL,
    category TEXT NOT NULL,
    entry_type TEXT NOT NULL,
    date TEXT NOT NULL,
    invoice_number TEXT,
    description TEXT NOT NULL,
    amount TEXT NOT NULL,
    is_vat_exempt INTEGER NOT NULL DEFAULT 0,
    deduction_percent TEXT,
    dollar_rate TEXT,
    invoice_file_url TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_vat_entries_year_period ON vat_entries(year, period)`,
  `CREATE INDEX IF NOT EXISTS idx_vat_entries_date ON vat_entries(date)`,
  `CREATE INDEX IF NOT EXISTS idx_vat_entries_tax_code ON vat_entries(tax_code)`,
]

const VAT_ENTRIES_COLUMNS = [
  'ALTER TABLE vat_entries ADD COLUMN sales_document_id TEXT',
  'CREATE INDEX IF NOT EXISTS idx_vat_entries_sales_document_id ON vat_entries(sales_document_id)',
]

const SALES_DOCUMENTS_TABLES = [
  `CREATE TABLE IF NOT EXISTS companies (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    name_en TEXT,
    tax_id TEXT,
    tax_id_type TEXT NOT NULL DEFAULT 'company',
    address TEXT,
    city TEXT,
    zip_code TEXT,
    country TEXT NOT NULL DEFAULT 'IL',
    preferred_language TEXT NOT NULL DEFAULT 'he',
    phone TEXT,
    email TEXT,
    website TEXT,
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_companies_name ON companies(name)`,
  `CREATE INDEX IF NOT EXISTS idx_companies_tax_id ON companies(tax_id)`,
  `CREATE TABLE IF NOT EXISTS service_items (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    name_en TEXT,
    description TEXT,
    unit TEXT NOT NULL DEFAULT 'item',
    default_unit_price TEXT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'ILS',
    vat_applicable INTEGER NOT NULL DEFAULT 1,
    is_active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_service_items_name ON service_items(name)`,
  `CREATE INDEX IF NOT EXISTS idx_service_items_is_active ON service_items(is_active)`,
  `CREATE TABLE IF NOT EXISTS company_item_prices (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    service_item_id TEXT NOT NULL REFERENCES service_items(id) ON DELETE CASCADE,
    unit_price TEXT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'ILS',
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_company_item_prices_pair ON company_item_prices(company_id, service_item_id)`,
  `CREATE TABLE IF NOT EXISTS sales_documents (
    id TEXT PRIMARY KEY,
    doc_type TEXT NOT NULL,
    doc_number INTEGER,
    number_prefix TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    language TEXT NOT NULL DEFAULT 'he',
    issue_date TEXT NOT NULL,
    due_date TEXT,
    valid_until TEXT,
    company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
    person_id TEXT REFERENCES people(id) ON DELETE SET NULL,
    client_name TEXT,
    client_tax_id TEXT,
    client_address TEXT,
    client_country TEXT,
    client_email TEXT,
    client_phone TEXT,
    issuer_json TEXT,
    currency TEXT NOT NULL DEFAULT 'ILS',
    exchange_rate TEXT,
    total_ils TEXT NOT NULL DEFAULT '0',
    vat_mode TEXT NOT NULL DEFAULT 'standard',
    vat_rate TEXT NOT NULL DEFAULT '0.18',
    subtotal TEXT NOT NULL DEFAULT '0',
    vat_amount TEXT NOT NULL DEFAULT '0',
    total TEXT NOT NULL DEFAULT '0',
    notes TEXT,
    internal_notes TEXT,
    allocation_number TEXT,
    related_document_id TEXT,
    credited_by_document_id TEXT,
    vat_entry_id TEXT,
    issued_at TEXT,
    cancelled_at TEXT,
    cancel_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sales_documents_doc_type ON sales_documents(doc_type)`,
  `CREATE INDEX IF NOT EXISTS idx_sales_documents_status ON sales_documents(status)`,
  `CREATE INDEX IF NOT EXISTS idx_sales_documents_issue_date ON sales_documents(issue_date)`,
  `CREATE INDEX IF NOT EXISTS idx_sales_documents_company_id ON sales_documents(company_id)`,
  `CREATE INDEX IF NOT EXISTS idx_sales_documents_related_document_id ON sales_documents(related_document_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_sales_documents_type_number ON sales_documents(doc_type, doc_number)`,
  `CREATE TABLE IF NOT EXISTS sales_document_lines (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES sales_documents(id) ON DELETE CASCADE,
    service_item_id TEXT REFERENCES service_items(id) ON DELETE SET NULL,
    price_source TEXT NOT NULL DEFAULT 'manual',
    position INTEGER NOT NULL DEFAULT 0,
    description TEXT NOT NULL,
    quantity TEXT NOT NULL DEFAULT '1',
    unit_price TEXT NOT NULL DEFAULT '0',
    discount_percent TEXT,
    vat_applicable INTEGER NOT NULL DEFAULT 1,
    line_total TEXT NOT NULL DEFAULT '0',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sales_document_lines_document_id ON sales_document_lines(document_id)`,
  `CREATE INDEX IF NOT EXISTS idx_sales_document_lines_service_item_id ON sales_document_lines(service_item_id)`,
  `CREATE TABLE IF NOT EXISTS sales_document_payments (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES sales_documents(id) ON DELETE CASCADE,
    method TEXT NOT NULL DEFAULT 'bank_transfer',
    amount TEXT NOT NULL,
    paid_date TEXT NOT NULL,
    reference TEXT,
    bank_details TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sales_document_payments_document_id ON sales_document_payments(document_id)`,
  `CREATE TABLE IF NOT EXISTS sales_document_counters (
    id TEXT PRIMARY KEY,
    doc_type TEXT NOT NULL,
    last_number INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
]

const TASK_PEOPLE_TABLE = [
  `CREATE TABLE IF NOT EXISTS task_people (
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_task_people_task_id ON task_people(task_id)`,
  `CREATE INDEX IF NOT EXISTS idx_task_people_person_id ON task_people(person_id)`,
]

let pgPool: Pool | null = null

function getPgPool(): Pool {
  if (!pgPool) {
    const url = process.env.DATABASE_URL
    if (!url) throw new Error('DATABASE_URL is required for Postgres')
    pgPool = new Pool({ connectionString: url })
  }
  return pgPool
}

/** SQLite cannot DROP NOT NULL. Rebuild commitments when person_id is still required. */
function relaxCommitmentsPersonId(sqlite: Database) {
  const cols = sqlite.prepare(`PRAGMA table_info(commitments)`).all() as { name: string; notnull: number }[]
  if (cols.length === 0) return
  const person = cols.find((c) => c.name === 'person_id')
  const hasSender = cols.some((c) => c.name === 'sender_jid')
  if (person && person.notnull === 0 && hasSender) return
  if (person && person.notnull === 0 && !hasSender) {
    sqlite.prepare(`ALTER TABLE commitments ADD COLUMN sender_jid TEXT`).run()
    sqlite.prepare(`ALTER TABLE commitments ADD COLUMN sender_name TEXT`).run()
    return
  }
  sqlite.exec(`
    CREATE TABLE commitments__nullable (
      id TEXT PRIMARY KEY NOT NULL,
      person_id TEXT REFERENCES people(id) ON DELETE CASCADE,
      sender_jid TEXT,
      sender_name TEXT,
      owner TEXT NOT NULL,
      content TEXT NOT NULL,
      due_inferred TEXT,
      source TEXT NOT NULL,
      source_id TEXT,
      source_snippet TEXT,
      status TEXT NOT NULL DEFAULT 'proposed',
      task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO commitments__nullable (
      id, person_id, owner, content, due_inferred, source, source_id, source_snippet, status, task_id, created_at, updated_at
    )
    SELECT id, person_id, owner, content, due_inferred, source, source_id, source_snippet, status, task_id, created_at, updated_at
    FROM commitments;
    DROP TABLE commitments;
    ALTER TABLE commitments__nullable RENAME TO commitments;
    CREATE INDEX IF NOT EXISTS idx_commitments_person_id ON commitments(person_id);
    CREATE INDEX IF NOT EXISTS idx_commitments_status ON commitments(status);
    CREATE INDEX IF NOT EXISTS idx_commitments_task_id ON commitments(task_id);
  `)
}

/**
 * Idempotent, additive schema catch-up (ALTER/CREATE IF NOT EXISTS/seed rows).
 * Every statement is wrapped in try/catch because most of them fail harmlessly
 * once the column/table/row already exists.
 */
function applySqliteMigrations(sqlite: Database) {
  for (const sql of CALENDAR_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const sql of PEOPLE_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const sql of WORKSPACES_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of WORKSPACES_SEED) {
    try { sqlite.prepare(sql).run() } catch (_) { /* already seeded */ }
  }
  for (const sql of WORKSPACES_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const sql of WORLD_SCOPE_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const sql of WORLD_SCOPE_INDEXES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* index already exists */ }
  }
  for (const sql of WORKSPACES_KIND_SEED) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of PERSON_WORKSPACES_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of TASKS_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const sql of WORKSPACE_NOTION_DATABASES_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of WORKSPACE_NOTION_DATABASES_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const step of TASK_SYNC_COLUMNS) {
    let added = false
    try { sqlite.prepare(step.add).run(); added = true } catch (_) { /* column already exists */ }
    if (added) {
      for (const sql of step.backfill) {
        try { sqlite.prepare(sql).run() } catch (_) { /* backfill is best-effort */ }
      }
    }
  }
  for (const sql of TASK_SYNC_INDEXES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* index already exists */ }
  }
  for (const sql of TASK_UPDATES_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of PEOPLE_NOTION_SOURCES_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of PEOPLE_NOTION_SOURCES_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const sql of NOTION_STATUS_OVERRIDES_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of NOTION_FIELD_BASELINES_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of BACKUP_RUNS_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of FEED_TABLES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of READING_LIST_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of FACTS_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of MEMORY_TABLES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of HEALTH_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of NOTION_RELEASE_TABLES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of TIER1_QA_TABLES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of CHAT_MESSAGES_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of AGENT_TABLES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of FINANCE_TABLES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of FINANCE_TRADES_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const sql of FINANCE_TRANSACTIONS_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const sql of BANK_TABLES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of WORK_CONNECTORS_TABLES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of FINANCE_CATEGORY_RULES_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of FINANCE_CUSTOM_CATEGORIES_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of FINANCE_INSIGHT_NARRATIVES_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of FINANCE_DEBTS_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of FINANCE_PENSION_POLICIES_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of FINANCE_CFO_REPORTS_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of PUSH_SUBSCRIPTIONS_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of EXPO_PUSH_TOKENS_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of FCM_PUSH_TOKENS_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of PUSH_DELIVERY_LOG_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of PUSH_DELIVERY_LOG_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const sql of NOTIFICATIONS_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of NOTIFICATIONS_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const sql of TASK_PEOPLE_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of MEETING_STRUCTURE_TABLES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of CONTACT_GRAPH_TABLES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column/table already exists */ }
  }
  for (const sql of PERSON_CONTEXT_TABLES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column/table already exists */ }
  }
  try { relaxCommitmentsPersonId(sqlite) } catch (_) { /* commitments table not ready */ }
  for (const sql of COMMITMENT_SOURCE_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const sql of VAT_ENTRIES_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of VAT_ENTRIES_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const sql of SALES_DOCUMENTS_TABLES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of WHATSAPP_TABLES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of WHATSAPP_GROUPS_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const sql of WHATSAPP_LABELS_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const sql of AGENT_TRIGGERS_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of GOOGLE_CONNECTIONS_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of NOTIFICATION_PREFERENCES_TABLE) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of NOTIFICATION_PREFERENCES_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const sql of USER_SETTINGS_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const sql of AGENT_RUNTIME_TABLES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of [...WHATSAPP_DM_TABLES, ...EMAIL_VOICE_TABLES, ...PERSON_TRAIT_TABLES, ...HARNESS_TABLES]) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column/table already exists */ }
  }
  for (const sql of SLACK_TABLES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of SLACK_COLUMNS) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
  for (const sql of TEAMS_TABLES) {
    try { sqlite.prepare(sql).run() } catch (_) { /* ignore */ }
  }
  for (const sql of [
    'ALTER TABLE people ADD COLUMN warmth_note TEXT',
    'ALTER TABLE people ADD COLUMN warmth_note_updated_at TEXT',
    'ALTER TABLE meeting_series ADD COLUMN warmth_note TEXT',
    'ALTER TABLE meeting_series ADD COLUMN warmth_note_updated_at TEXT',
    'ALTER TABLE meeting_analyses ADD COLUMN whatsapp_notified_at TEXT',
    'ALTER TABLE meeting_analyses ADD COLUMN improve_tags TEXT',
    'ALTER TABLE meeting_analyses ADD COLUMN person_tags TEXT',
    'ALTER TABLE meeting_analyses ADD COLUMN tags_version INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE meeting_analyses ADD COLUMN workspace_ids TEXT',
    'ALTER TABLE meeting_analyses ADD COLUMN tags_at TEXT',
    'ALTER TABLE people ADD COLUMN harness_behavioral INTEGER NOT NULL DEFAULT 1',
    // Speaker labels are not names: they mis-attribute other people's words (docs/specs/harness-behavioral-insights.md).
    "DELETE FROM person_aliases WHERE alias_norm GLOB 'דובר [0-9]*' OR alias_norm GLOB 'דוברת [0-9]*' OR alias_norm GLOB 'speaker [0-9]*' OR alias_norm GLOB 'speaker_[0-9]*' OR alias_norm = 'אחי'",
    'ALTER TABLE people ADD COLUMN traits_at TEXT',
    'ALTER TABLE harness_insights ADD COLUMN notified_at TEXT',
    'ALTER TABLE harness_insights ADD COLUMN facts_hash TEXT',
    "ALTER TABLE memories ADD COLUMN status TEXT NOT NULL DEFAULT 'active'",
    'ALTER TABLE memories ADD COLUMN evidence TEXT',
    'ALTER TABLE memories ADD COLUMN replaces_memory_id TEXT',
    'CREATE INDEX IF NOT EXISTS idx_memories_status ON memories(status)',
    'ALTER TABLE person_email_threads ADD COLUMN reply_need TEXT',
    'ALTER TABLE person_email_threads ADD COLUMN reply_need_at TEXT',
    'ALTER TABLE user_settings ADD COLUMN slack_commitment_scan_cursor TEXT',
    'ALTER TABLE user_settings ADD COLUMN slack_cron_enabled INTEGER DEFAULT 1',
    'ALTER TABLE user_settings ADD COLUMN slack_cron_last_run_at TEXT',
    'ALTER TABLE user_settings ADD COLUMN slack_cron_last_result TEXT',
    'ALTER TABLE user_settings ADD COLUMN slack_sync_last_run_at TEXT',
    'ALTER TABLE user_settings ADD COLUMN slack_sync_last_result TEXT',
    'ALTER TABLE user_settings ADD COLUMN slack_watch_defaults_at TEXT',
    'ALTER TABLE user_settings ADD COLUMN teams_commitment_scan_cursor TEXT',
    'ALTER TABLE identity_queue ADD COLUMN email TEXT',
    'ALTER TABLE people ADD COLUMN attention_ack_at TEXT',
    // spec: harness-hardening
    "ALTER TABLE harness_insights ADD COLUMN tier TEXT NOT NULL DEFAULT 'insight'",
    "ALTER TABLE harness_insights ADD COLUMN mode TEXT NOT NULL DEFAULT 'live'",
    'ALTER TABLE harness_insights ADD COLUMN material_key TEXT',
    'ALTER TABLE harness_insights ADD COLUMN closed_material_key TEXT',
    'ALTER TABLE harness_insights ADD COLUMN facts TEXT',
    'ALTER TABLE harness_insights ADD COLUMN episode INTEGER NOT NULL DEFAULT 1',
    'ALTER TABLE harness_insights ADD COLUMN first_seen_at TEXT',
    'ALTER TABLE harness_insights ADD COLUMN first_shown_at TEXT',
    'ALTER TABLE harness_insights ADD COLUMN last_fired_at TEXT',
    'ALTER TABLE harness_insights ADD COLUMN clear_streak INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE harness_insights ADD COLUMN closed_by TEXT',
    'ALTER TABLE harness_insights ADD COLUMN closed_reason TEXT',
    'ALTER TABLE harness_insights ADD COLUMN resolved_at TEXT',
    'ALTER TABLE harness_insights ADD COLUMN snoozed_until TEXT',
    'ALTER TABLE harness_insights ADD COLUMN push_attempts INTEGER NOT NULL DEFAULT 0',
    'CREATE INDEX IF NOT EXISTS idx_harness_insights_status_mode_tier ON harness_insights(status, mode, tier)',
    'ALTER TABLE person_email_threads ADD COLUMN recipient_count INTEGER',
    'ALTER TABLE user_settings ADD COLUMN harness_index_pending_scopes TEXT',
    'ALTER TABLE user_settings ADD COLUMN harness_lifecycle_migrated_at TEXT',
    "ALTER TABLE user_settings ADD COLUMN harness_quiet_start TEXT NOT NULL DEFAULT '22:00'",
    "ALTER TABLE user_settings ADD COLUMN harness_quiet_end TEXT NOT NULL DEFAULT '07:00'",
    'ALTER TABLE user_settings ADD COLUMN harness_push_daily_max INTEGER NOT NULL DEFAULT 3',
    'ALTER TABLE user_settings ADD COLUMN harness_detector_modes TEXT',
    'ALTER TABLE commitments ADD COLUMN done_at TEXT',
    // specs: harness-sources-and-coverage, harness-new-insights
    'ALTER TABLE user_settings ADD COLUMN harness_source_stamps TEXT',
    'ALTER TABLE user_settings ADD COLUMN harness_scope_stamps TEXT',
    'ALTER TABLE user_settings ADD COLUMN harness_digest_sent_on TEXT',
    'ALTER TABLE harness_insights ADD COLUMN shadow_verdict TEXT',
    'ALTER TABLE harness_insights ADD COLUMN shadow_verdict_at TEXT',
    'ALTER TABLE harness_runs ADD COLUMN visible INTEGER NOT NULL DEFAULT 0',
  ]) {
    try { sqlite.prepare(sql).run() } catch (_) { /* column already exists */ }
  }
}

/**
 * Per-connection SQLite tuning. All of these are safe for a single Node process
 * (plus occasional CLI access) on one host:
 *   - WAL: readers no longer block on writers (cron writes vs. UI reads); the
 *     mode is persisted in the DB file, so the drizzle-kit / sqlite3 CLI see it too.
 *   - synchronous=NORMAL: with WAL this is durable against a process crash and
 *     avoids an fsync on every transaction (big win on EBS gp2/gp3).
 *   - busy_timeout: wait instead of throwing SQLITE_BUSY when two writers overlap.
 * foreign_keys is deliberately left at SQLite's default (OFF): turning it on would
 * start enforcing/cascading constraints the app has never run with.
 */
function tuneSqlite(sqlite: Database) {
  try { sqlite.pragma('journal_mode = WAL') } catch (_) { /* read-only FS etc. */ }
  try { sqlite.pragma('synchronous = NORMAL') } catch (_) { /* ignore */ }
  try { sqlite.pragma('busy_timeout = 5000') } catch (_) { /* ignore */ }
}

type SqliteDrizzle = ReturnType<typeof drizzleSqlite<typeof schemaSqlite>>

/**
 * Process-wide SQLite connection cache (production only).
 *
 * Before this, every getDb() call — i.e. every tRPC request and every cron hit,
 * ~15 of them a minute — opened a brand-new better-sqlite3 connection and replayed
 * the whole applySqliteMigrations() block (hundreds of statements, most of them
 * throwing and being caught). Connections were never closed. On a 1 GB EC2 box
 * that is the dominant per-request CPU and memory cost.
 *
 * Kept on globalThis so Next.js route chunks (which may each get their own copy
 * of this module) still share one handle. Keyed by path so a DATABASE_PATH change
 * between calls (tests, scripts) is honoured.
 *
 * Not used under vitest or in development: tests wipe tables and rely on the
 * next getDb() re-seeding defaults, and dev benefits from re-running newly added
 * migrations without a restart. Behaviour there is exactly as before.
 */
type DbCache = { path: string; db: SqliteDrizzle }
const DB_CACHE_KEY = '__akSystemSqliteDb__'

function shouldCacheConnection(): boolean {
  if (process.env.VITEST || process.env.NODE_ENV === 'test') return false
  if (process.env.AK_DB_NO_CACHE === '1') return false
  return process.env.NODE_ENV === 'production'
}

function openSqlite(dbPath: string): SqliteDrizzle {
  const dir = path.dirname(dbPath)
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  const sqlite = new Database(dbPath)
  tuneSqlite(sqlite)
  applySqliteMigrations(sqlite)
  return drizzleSqlite(sqlite, { schema: schemaSqlite })
}

export function getDb() {
  if (usePostgres()) {
    const pool = getPgPool()
    return drizzlePg(pool, { schema: schemaPg })
  }
  const dbPath = getDbPath()
  if (!shouldCacheConnection()) return openSqlite(dbPath)

  const g = globalThis as unknown as Record<string, DbCache | undefined>
  const cached = g[DB_CACHE_KEY]
  if (cached && cached.path === dbPath) return cached.db
  const db = openSqlite(dbPath)
  g[DB_CACHE_KEY] = { path: dbPath, db }
  return db
}

// Export the schema that matches the current driver so routers use the correct tables
const schema = usePostgres() ? schemaPg : schemaSqlite

export const people = schema.people
export const personExternalIds = schema.personExternalIds
export const projects = schema.projects
export const projectPeople = schema.projectPeople
export const workspaces = schema.workspaces
export const personWorkspaces = schema.personWorkspaces
export const WORKSPACE_KINDS = schemaPg.WORKSPACE_KINDS
export const workspaceNotionDatabases = schema.workspaceNotionDatabases
export const peopleNotionSources = schema.peopleNotionSources
export const notionStatusOverrides = schema.notionStatusOverrides
export const notionFieldBaselines = schema.notionFieldBaselines
export const backupRuns = schema.backupRuns
export const MEETING_CATEGORIES = schemaPg.MEETING_CATEGORIES
export const PEOPLE_STATUSES = schemaPg.PEOPLE_STATUSES
export const PEOPLE_SOURCES = schemaPg.PEOPLE_SOURCES
export const TASK_SOURCES = schemaPg.TASK_SOURCES
export const PROJECT_SOURCES = schemaPg.PROJECT_SOURCES
export const PERSON_EXTERNAL_PROVIDERS = schemaPg.PERSON_EXTERNAL_PROVIDERS
export const meetings = schema.meetings
export const meetingSeries = schema.meetingSeries
export const meetingTypes = schema.meetingTypes
export const meetingPeople = schema.meetingPeople
export const meetingNotes = schema.meetingNotes
export const meetingNotePeople = schema.meetingNotePeople
export const meetingNoteProjects = schema.meetingNoteProjects
export const meetingAnalyses = schema.meetingAnalyses
export const meetingPreps = schema.meetingPreps
export const meetingTopics = schema.meetingTopics
export const MEETING_PREP_SOURCES = schemaPg.MEETING_PREP_SOURCES
export const seriesRoster = schema.seriesRoster
export const meetingRosterExceptions = schema.meetingRosterExceptions
export const whatsappPersonLinks = schema.whatsappPersonLinks
export const duplicateReviews = schema.duplicateReviews
export const personAliases = schema.personAliases
export const identityQueue = schema.identityQueue
export const whatsappDmMessages = schema.whatsappDmMessages
export const whatsappDmSummaries = schema.whatsappDmSummaries
export const commitments = schema.commitments
export const COMMITMENT_STATUSES = schemaPg.COMMITMENT_STATUSES
export const COMMITMENT_SOURCES = schemaPg.COMMITMENT_SOURCES
export const COMMITMENT_OWNERS = schemaPg.COMMITMENT_OWNERS
export const personEmailThreads = schema.personEmailThreads
export const personSourceScans = schema.personSourceScans
export const personObservations = schema.personObservations
export const personTraits = schema.personTraits
export const personTraitEvidence = schema.personTraitEvidence
export const harnessNodes = schema.harnessNodes
export const harnessEdges = schema.harnessEdges
export const harnessInsights = schema.harnessInsights
export const harnessRuns = schema.harnessRuns
export const harnessMutes = schema.harnessMutes
export const HARNESS_NODE_KINDS = schemaPg.HARNESS_NODE_KINDS
export const HARNESS_EDGE_KINDS = schemaPg.HARNESS_EDGE_KINDS
export const HARNESS_INSIGHT_SEVERITIES = schemaPg.HARNESS_INSIGHT_SEVERITIES
export const HARNESS_INSIGHT_STATUSES = schemaPg.HARNESS_INSIGHT_STATUSES
export const PERSON_TRAIT_STATUSES = schemaPg.PERSON_TRAIT_STATUSES
export const PERSON_TRAIT_SOURCE_KINDS = schemaPg.PERSON_TRAIT_SOURCE_KINDS
export const voiceRecordings = schema.voiceRecordings
export const voiceRecordingPeople = schema.voiceRecordingPeople
export const voiceTranscriptSegments = schema.voiceTranscriptSegments
export const voiceSpeakerIdentities = schema.voiceSpeakerIdentities
export const voicePrints = schema.voicePrints
export const VOICE_RECORDING_STATUSES = schemaPg.VOICE_RECORDING_STATUSES
export const VOICE_SPEAKER_STATES = schemaPg.VOICE_SPEAKER_STATES
export const SERIES_ROSTER_SOURCES = schemaPg.SERIES_ROSTER_SOURCES
export const ROSTER_EXCEPTION_KINDS = schemaPg.ROSTER_EXCEPTION_KINDS
export const tasks = schema.tasks
export const taskPeople = schema.taskPeople
export const taskUpdates = schema.taskUpdates
export const financeTrades = schema.financeTrades
export const financeTransactions = schema.financeTransactions
export const bankConnections = schema.bankConnections
export const bankAccounts = schema.bankAccounts
export const financeCategoryRules = schema.financeCategoryRules
export const financeCustomCategories = schema.financeCustomCategories
export const financeInsightNarratives = schema.financeInsightNarratives
export const financeDebts = schema.financeDebts
export const financePensionPolicies = schema.financePensionPolicies
export const financeCfoReports = schema.financeCfoReports
export const feedSources = schema.feedSources
export const feedItems = schema.feedItems
export const feedDigests = schema.feedDigests
export const readingListItems = schema.readingListItems
export const facts = schema.facts
export const chatMessages = schema.chatMessages
export const agentThreads = schema.agentThreads
export const agentMessages = schema.agentMessages
export const agentTriggers = schema.agentTriggers
export const agentSchedules = schema.agentSchedules
export const tier1QaSnapshots = schema.tier1QaSnapshots
export const notionReleaseSeen = schema.notionReleaseSeen
export const healthMetrics = schema.healthMetrics
export const vatEntries = schema.vatEntries
export const pushSubscriptions = schema.pushSubscriptions
export const expoPushTokens = schema.expoPushTokens
export const fcmPushTokens = schema.fcmPushTokens
export const pushDeliveryLog = schema.pushDeliveryLog
export const notifications = schema.notifications
export const whatsappLabels = schema.whatsappLabels
export const whatsappGroups = schema.whatsappGroups
export const whatsappMessages = schema.whatsappMessages
export const slackConnections = schema.slackConnections
export const slackChannels = schema.slackChannels
export const slackMessages = schema.slackMessages
export const slackDigestTags = schema.slackDigestTags
export const slackMembers = schema.slackMembers
export const teamsChats = schema.teamsChats
export const teamsMessages = schema.teamsMessages
export const notificationPreferences = schema.notificationPreferences
export const hugoInstructions = schema.hugoInstructions
export const memories = schema.memories
export const memoryLinks = schema.memoryLinks
export const agentFeedback = schema.agentFeedback
export const agentEpisodes = schema.agentEpisodes
export const ownerProfile = schema.ownerProfile
export const workspaceCalendars = schema.workspaceCalendars
export const userSettings = schema.userSettings
export const companies = schema.companies
export const serviceItems = schema.serviceItems
export const companyItemPrices = schema.companyItemPrices
export const salesDocuments = schema.salesDocuments
export const salesDocumentLines = schema.salesDocumentLines
export const salesDocumentPayments = schema.salesDocumentPayments
export const salesDocumentCounters = schema.salesDocumentCounters
export const agentRunLogs = schema.agentRunLogs
export const agentJobs = schema.agentJobs
export const agentCache = schema.agentCache

// Re-export MEETING_CATEGORIES from pg (same value) and types from schema (sqlite has the type exports)
export type MeetingCategory = typeof schemaPg.MEETING_CATEGORIES[number]
export type Fact = typeof schemaPg.facts.$inferSelect
export type NewFact = typeof schemaPg.facts.$inferInsert
export type ChatMessage = typeof schemaPg.chatMessages.$inferSelect
export type NewChatMessage = typeof schemaPg.chatMessages.$inferInsert
export type AgentThread = typeof schemaPg.agentThreads.$inferSelect
export type NewAgentThread = typeof schemaPg.agentThreads.$inferInsert
export type AgentMessage = typeof schemaPg.agentMessages.$inferSelect
export type NewAgentMessage = typeof schemaPg.agentMessages.$inferInsert
export type AgentTrigger = typeof schemaPg.agentTriggers.$inferSelect
export type NewAgentTrigger = typeof schemaPg.agentTriggers.$inferInsert
export type AgentSchedule = typeof schemaPg.agentSchedules.$inferSelect
export type NewAgentSchedule = typeof schemaPg.agentSchedules.$inferInsert
export type HealthMetric = typeof schemaPg.healthMetrics.$inferSelect
export type NewHealthMetric = typeof schemaPg.healthMetrics.$inferInsert
export type NotionReleaseSeen = typeof schemaPg.notionReleaseSeen.$inferSelect
export type Tier1QaSnapshot = typeof schemaPg.tier1QaSnapshots.$inferSelect
export type NewTier1QaSnapshot = typeof schemaPg.tier1QaSnapshots.$inferInsert
export type PushSubscription = typeof schemaPg.pushSubscriptions.$inferSelect
export type NewPushSubscription = typeof schemaPg.pushSubscriptions.$inferInsert
export type Person = typeof schemaPg.people.$inferSelect
export type NewPerson = typeof schemaPg.people.$inferInsert
export type Project = typeof schemaPg.projects.$inferSelect
export type NewProject = typeof schemaPg.projects.$inferInsert
export type Workspace = typeof schemaPg.workspaces.$inferSelect
export type NewWorkspace = typeof schemaPg.workspaces.$inferInsert
export type WorkspaceKind = (typeof schemaPg.WORKSPACE_KINDS)[number]
export type PersonWorkspace = typeof schemaPg.personWorkspaces.$inferSelect
export type NewPersonWorkspace = typeof schemaPg.personWorkspaces.$inferInsert
export type WorkspaceNotionDatabase = typeof schemaPg.workspaceNotionDatabases.$inferSelect
export type NewWorkspaceNotionDatabase = typeof schemaPg.workspaceNotionDatabases.$inferInsert
export type PeopleNotionSource = typeof schemaPg.peopleNotionSources.$inferSelect
export type NewPeopleNotionSource = typeof schemaPg.peopleNotionSources.$inferInsert
export type NotionStatusOverride = typeof schemaPg.notionStatusOverrides.$inferSelect
export type NewNotionStatusOverride = typeof schemaPg.notionStatusOverrides.$inferInsert
export type BackupRun = typeof schemaPg.backupRuns.$inferSelect
export type NewBackupRun = typeof schemaPg.backupRuns.$inferInsert
export const TASK_STATUSES = schemaPg.TASK_STATUSES
export type TaskStatusValue = (typeof schemaPg.TASK_STATUSES)[number]
export type Meeting = typeof schemaPg.meetings.$inferSelect
export type NewMeeting = typeof schemaPg.meetings.$inferInsert
export type MeetingSeries = typeof schemaPg.meetingSeries.$inferSelect
export type NewMeetingSeries = typeof schemaPg.meetingSeries.$inferInsert
export type MeetingType = typeof schemaPg.meetingTypes.$inferSelect
export type NewMeetingType = typeof schemaPg.meetingTypes.$inferInsert
export type PersonStatus = (typeof schemaPg.PEOPLE_STATUSES)[number]
export type PersonSource = (typeof schemaPg.PEOPLE_SOURCES)[number]
export type TaskSource = (typeof schemaPg.TASK_SOURCES)[number]
export type ProjectSource = (typeof schemaPg.PROJECT_SOURCES)[number]
export type PersonExternalProvider = (typeof schemaPg.PERSON_EXTERNAL_PROVIDERS)[number]
export type PersonExternalId = typeof schemaPg.personExternalIds.$inferSelect
export type MeetingNote = typeof schemaPg.meetingNotes.$inferSelect
export type MeetingAnalysis = typeof schemaPg.meetingAnalyses.$inferSelect
export type NewMeetingAnalysis = typeof schemaPg.meetingAnalyses.$inferInsert
export type MeetingTopic = typeof schemaPg.meetingTopics.$inferSelect
export type NewMeetingTopic = typeof schemaPg.meetingTopics.$inferInsert
export type MeetingPrep = typeof schemaPg.meetingPreps.$inferSelect
export type NewMeetingPrep = typeof schemaPg.meetingPreps.$inferInsert
export type MeetingPrepSource = (typeof schemaPg.MEETING_PREP_SOURCES)[number]
export type SeriesRosterRow = typeof schemaPg.seriesRoster.$inferSelect
export type MeetingRosterException = typeof schemaPg.meetingRosterExceptions.$inferSelect
export type WhatsappPersonLink = typeof schemaPg.whatsappPersonLinks.$inferSelect
export type DuplicateReview = typeof schemaPg.duplicateReviews.$inferSelect
export type PersonAlias = typeof schemaPg.personAliases.$inferSelect
export type IdentityQueueRow = typeof schemaPg.identityQueue.$inferSelect
export type WhatsappDmMessage = typeof schemaPg.whatsappDmMessages.$inferSelect
export type WhatsappDmSummary = typeof schemaPg.whatsappDmSummaries.$inferSelect
export type Commitment = typeof schemaPg.commitments.$inferSelect
export type CommitmentStatus = (typeof schemaPg.COMMITMENT_STATUSES)[number]
export type CommitmentSource = (typeof schemaPg.COMMITMENT_SOURCES)[number]
export type CommitmentOwner = (typeof schemaPg.COMMITMENT_OWNERS)[number]
export type SlackConnection = typeof schemaPg.slackConnections.$inferSelect
export type SlackChannel = typeof schemaPg.slackChannels.$inferSelect
export type SlackMessage = typeof schemaPg.slackMessages.$inferSelect
export type SlackDigestTag = typeof schemaPg.slackDigestTags.$inferSelect
export type SlackMember = typeof schemaPg.slackMembers.$inferSelect
export type TeamsChat = typeof schemaPg.teamsChats.$inferSelect
export type TeamsMessage = typeof schemaPg.teamsMessages.$inferSelect
export type PersonEmailThread = typeof schemaPg.personEmailThreads.$inferSelect
export type VoiceRecording = typeof schemaPg.voiceRecordings.$inferSelect
export type VoiceRecordingStatus = (typeof schemaPg.VOICE_RECORDING_STATUSES)[number]
export type VoiceTranscriptSegmentRow = typeof schemaPg.voiceTranscriptSegments.$inferSelect
export type VoiceSpeakerIdentity = typeof schemaPg.voiceSpeakerIdentities.$inferSelect
export type VoiceSpeakerState = (typeof schemaPg.VOICE_SPEAKER_STATES)[number]
export type HarnessNode = typeof schemaPg.harnessNodes.$inferSelect
export type HarnessEdge = typeof schemaPg.harnessEdges.$inferSelect
export type HarnessInsight = typeof schemaPg.harnessInsights.$inferSelect
export type HarnessRun = typeof schemaPg.harnessRuns.$inferSelect
export type HarnessNodeKind = (typeof schemaPg.HARNESS_NODE_KINDS)[number]
export type HarnessEdgeKind = (typeof schemaPg.HARNESS_EDGE_KINDS)[number]
export type HarnessInsightSeverity = (typeof schemaPg.HARNESS_INSIGHT_SEVERITIES)[number]
export type HarnessInsightStatus = (typeof schemaPg.HARNESS_INSIGHT_STATUSES)[number]
export type VoicePrint = typeof schemaPg.voicePrints.$inferSelect
export type SeriesRosterSource = (typeof schemaPg.SERIES_ROSTER_SOURCES)[number]
export type RosterExceptionKind = (typeof schemaPg.ROSTER_EXCEPTION_KINDS)[number]
export type Task = typeof schemaPg.tasks.$inferSelect
export type NewTask = typeof schemaPg.tasks.$inferInsert
export type TaskUpdate = typeof schemaPg.taskUpdates.$inferSelect
export type FinanceTrade = typeof schemaPg.financeTrades.$inferSelect
export type NewFinanceTrade = typeof schemaPg.financeTrades.$inferInsert
export type FinanceTransaction = typeof schemaPg.financeTransactions.$inferSelect
export type NewFinanceTransaction = typeof schemaPg.financeTransactions.$inferInsert
export type BankConnection = typeof schemaPg.bankConnections.$inferSelect
export type NewBankConnection = typeof schemaPg.bankConnections.$inferInsert
export type BankAccount = typeof schemaPg.bankAccounts.$inferSelect
export type NewBankAccount = typeof schemaPg.bankAccounts.$inferInsert
export type FinanceCategoryRule = typeof schemaPg.financeCategoryRules.$inferSelect
export type NewFinanceCategoryRule = typeof schemaPg.financeCategoryRules.$inferInsert
export type FinanceCustomCategory = typeof schemaPg.financeCustomCategories.$inferSelect
export type NewFinanceCustomCategory = typeof schemaPg.financeCustomCategories.$inferInsert
export type FinanceInsightNarrative = typeof schemaPg.financeInsightNarratives.$inferSelect
export type NewFinanceInsightNarrative = typeof schemaPg.financeInsightNarratives.$inferInsert
export type FinanceDebt = typeof schemaPg.financeDebts.$inferSelect
export type NewFinanceDebt = typeof schemaPg.financeDebts.$inferInsert
export type FinancePensionPolicy = typeof schemaPg.financePensionPolicies.$inferSelect
export type NewFinancePensionPolicy = typeof schemaPg.financePensionPolicies.$inferInsert
export type FinanceCfoReport = typeof schemaPg.financeCfoReports.$inferSelect
export type NewFinanceCfoReport = typeof schemaPg.financeCfoReports.$inferInsert
export const BANK_PROVIDERS = schemaPg.BANK_PROVIDERS
export const BANK_CONNECTION_STATUSES = schemaPg.BANK_CONNECTION_STATUSES
export type { BankProvider, BankConnectionStatus } from './schema.pg'
export type FeedSource = typeof schemaPg.feedSources.$inferSelect
export type NewFeedSource = typeof schemaPg.feedSources.$inferInsert
export type FeedItem = typeof schemaPg.feedItems.$inferSelect
export type NewFeedItem = typeof schemaPg.feedItems.$inferInsert
export type FeedDigest = typeof schemaPg.feedDigests.$inferSelect
export type NewFeedDigest = typeof schemaPg.feedDigests.$inferInsert
export type ReadingListItem = typeof schemaPg.readingListItems.$inferSelect
export type NewReadingListItem = typeof schemaPg.readingListItems.$inferInsert
export type VatEntry = typeof schemaPg.vatEntries.$inferSelect
export type NewVatEntry = typeof schemaPg.vatEntries.$inferInsert
export type Company = typeof schemaPg.companies.$inferSelect
export type NewCompany = typeof schemaPg.companies.$inferInsert
export type ServiceItem = typeof schemaPg.serviceItems.$inferSelect
export type NewServiceItem = typeof schemaPg.serviceItems.$inferInsert
export type CompanyItemPrice = typeof schemaPg.companyItemPrices.$inferSelect
export type NewCompanyItemPrice = typeof schemaPg.companyItemPrices.$inferInsert
export type SalesDocument = typeof schemaPg.salesDocuments.$inferSelect
export type NewSalesDocument = typeof schemaPg.salesDocuments.$inferInsert
export type SalesDocumentLine = typeof schemaPg.salesDocumentLines.$inferSelect
export type NewSalesDocumentLine = typeof schemaPg.salesDocumentLines.$inferInsert
export type SalesDocumentPayment = typeof schemaPg.salesDocumentPayments.$inferSelect
export type NewSalesDocumentPayment = typeof schemaPg.salesDocumentPayments.$inferInsert
export type SalesDocumentCounter = typeof schemaPg.salesDocumentCounters.$inferSelect
export type NewSalesDocumentCounter = typeof schemaPg.salesDocumentCounters.$inferInsert
export type WhatsappLabel = typeof schemaPg.whatsappLabels.$inferSelect
export type NewWhatsappLabel = typeof schemaPg.whatsappLabels.$inferInsert
export type WhatsappGroup = typeof schemaPg.whatsappGroups.$inferSelect
export type NewWhatsappGroup = typeof schemaPg.whatsappGroups.$inferInsert
export type WhatsappMessage = typeof schemaPg.whatsappMessages.$inferSelect
export type NewWhatsappMessage = typeof schemaPg.whatsappMessages.$inferInsert
export type NotificationPreference = typeof schemaPg.notificationPreferences.$inferSelect
export type NewNotificationPreference = typeof schemaPg.notificationPreferences.$inferInsert
export type HugoInstruction = typeof schemaPg.hugoInstructions.$inferSelect
export type NewHugoInstruction = typeof schemaPg.hugoInstructions.$inferInsert
export type Memory = typeof schemaPg.memories.$inferSelect
export type NewMemory = typeof schemaPg.memories.$inferInsert
export type MemoryLink = typeof schemaPg.memoryLinks.$inferSelect
export type NewMemoryLink = typeof schemaPg.memoryLinks.$inferInsert
export type AgentFeedback = typeof schemaPg.agentFeedback.$inferSelect
export type AgentEpisode = typeof schemaPg.agentEpisodes.$inferSelect
export type OwnerProfile = typeof schemaPg.ownerProfile.$inferSelect
export type AgentRunLog = typeof schemaPg.agentRunLogs.$inferSelect
export type NewAgentRunLog = typeof schemaPg.agentRunLogs.$inferInsert
export type AgentJob = typeof schemaPg.agentJobs.$inferSelect
export type NewAgentJob = typeof schemaPg.agentJobs.$inferInsert
export type AgentCacheEntry = typeof schemaPg.agentCache.$inferSelect
export type NewAgentCacheEntry = typeof schemaPg.agentCache.$inferInsert
export { MEMORY_KINDS, MEMORY_SOURCES, MEMORY_LINK_KINDS, MEMORY_LINK_ORIGINS, MEMORY_STATUSES, READING_LIST_STATUSES } from './schema'
export type { MemoryLinkKind, MemoryLinkOrigin, MemoryStatus } from './schema'
export type { MemoryKind, MemorySource, ReadingListStatus } from './schema'

/** Normalize select result to array (works with both SQLite .all() and Postgres Promise) */
export async function queryRows<T>(q: Promise<T[]> | { all(): T[] }): Promise<T[]> {
  if (q != null && typeof (q as Promise<T[]>).then === 'function') return q as Promise<T[]>
  if (q != null && typeof (q as { all(): T[] }).all === 'function') return Promise.resolve((q as { all(): T[] }).all())
  return []
}

/** Run a mutation (update/insert/delete) for both SQLite .run() and Postgres Promise */
export async function runMutation(q: Promise<unknown> | { run(): void }): Promise<void> {
  if (q != null && typeof (q as Promise<unknown>).then === 'function') {
    await (q as Promise<unknown>)
  } else if (q != null && typeof (q as { run(): void }).run === 'function') {
    ;(q as { run(): void }).run()
  }
}

export { desc, lt, lte, gt, gte, sql, eq, and, or, like, asc, isNull, inArray } from 'drizzle-orm'

// --- Work connectors (MS 365 Outlook + Slack) ---
export const ssoConnections = schema.ssoConnections
export const outlookCalendarSnapshot = schema.outlookCalendarSnapshot
export const connectorWriteActions = schema.connectorWriteActions
export type SsoConnection = typeof schemaPg.ssoConnections.$inferSelect
export type NewSsoConnection = typeof schemaPg.ssoConnections.$inferInsert
export type OutlookCalendarSnapshot = typeof schemaPg.outlookCalendarSnapshot.$inferSelect
export type NewOutlookCalendarSnapshot = typeof schemaPg.outlookCalendarSnapshot.$inferInsert
export type ConnectorWriteAction = typeof schemaPg.connectorWriteActions.$inferSelect
export type NewConnectorWriteAction = typeof schemaPg.connectorWriteActions.$inferInsert
