import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// The DSH plugin sets PMDESK_DATA_DIR before importing the kernel so one profile
// keeps its database next to the plugin data, not inside the package source tree.
const dataDir = process.env.PMDESK_DATA_DIR || path.join(__dirname, '..', 'data')
export const dataRoot = dataDir
fs.mkdirSync(dataDir, { recursive: true })

export const db = new DatabaseSync(process.env.WORKBENCH_DB || path.join(dataDir, 'workbench.db'))

db.exec('PRAGMA journal_mode = WAL')
db.exec('PRAGMA foreign_keys = ON')

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  title TEXT,
  role TEXT NOT NULL,
  avatar TEXT
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  background TEXT,
  goals_json TEXT,
  owner_org TEXT,
  owner_id TEXT,
  system_scope_json TEXT,
  enterprise_scope_json TEXT,
  conventions_json TEXT,
  status TEXT DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE TABLE IF NOT EXISTS iterations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  goal TEXT,
  start_date TEXT,
  end_date TEXT,
  capacity_days REAL DEFAULT 0,
  status TEXT DEFAULT 'planning',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS requirements (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  code TEXT,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  origin_type TEXT,
  source_json TEXT,
  clarification_json TEXT,
  involved_apps_json TEXT,
  snapshot_json TEXT,
  iteration_id TEXT,
  owner_id TEXT,
  priority_json TEXT,
  confirmed_at TEXT,
  confirmed_by TEXT,
  reject_reason TEXT,
  reject_count INTEGER DEFAULT 0,
  merged_into TEXT,
  discard_reason TEXT,
  suspended_from TEXT,
  stall_since TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS requirement_versions (
  id TEXT PRIMARY KEY,
  requirement_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  analysis_json TEXT,
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS prototypes (
  id TEXT PRIMARY KEY,
  requirement_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  pages_json TEXT,
  status TEXT DEFAULT 'draft',
  analysis_version INTEGER,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS specs (
  id TEXT PRIMARY KEY,
  requirement_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  markdown TEXT,
  html TEXT,
  analysis_version INTEGER,
  prototype_version INTEGER,
  status TEXT DEFAULT 'draft',
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS flowcharts (
  id TEXT PRIMARY KEY,
  requirement_id TEXT NOT NULL,
  analysis_version INTEGER NOT NULL,
  renderer TEXT NOT NULL,
  skill_binding_id TEXT,
  skill_slug TEXT,
  skill_version TEXT,
  source_json TEXT,
  html TEXT NOT NULL,
  html_size INTEGER,
  html_sha256 TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  requirement_id TEXT NOT NULL,
  spec_id TEXT NOT NULL,
  round INTEGER NOT NULL,
  reviewers_json TEXT,
  deadline TEXT,
  status TEXT NOT NULL,
  conclusion TEXT,
  summary TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE TABLE IF NOT EXISTS annotations (
  id TEXT PRIMARY KEY,
  review_id TEXT NOT NULL,
  section TEXT,
  quote TEXT,
  content TEXT,
  author_id TEXT,
  stale INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS suggestions (
  id TEXT PRIMARY KEY,
  review_id TEXT NOT NULL,
  requirement_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  title TEXT NOT NULL,
  detail TEXT,
  expected TEXT,
  status TEXT NOT NULL,
  annotation_ids_json TEXT,
  resolution_version INTEGER,
  resolution_note TEXT,
  reject_reason TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE TABLE IF NOT EXISTS changes (
  id TEXT PRIMARY KEY,
  requirement_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  reason TEXT,
  content TEXT,
  grade TEXT,
  impact_json TEXT,
  handling TEXT,
  status TEXT,
  before_spec TEXT,
  after_spec TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  requirement_id TEXT,
  type TEXT NOT NULL,
  message TEXT,
  payload_json TEXT,
  actor_id TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  project_id TEXT,
  type TEXT,
  title TEXT,
  body TEXT,
  read INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  requirement_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  proposal_id TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  requirement_id TEXT,
  action TEXT NOT NULL,
  payload_json TEXT,
  diff_json TEXT,
  status TEXT DEFAULT 'pending',
  created_by TEXT,
  created_at TEXT NOT NULL,
  applied_at TEXT
);
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  description TEXT,
  stage TEXT,
  input_schema_json TEXT,
  output_schema_json TEXT,
  prompt_template TEXT,
  artifact_template TEXT,
  validation_json TEXT,
  enabled INTEGER DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE (slug, version)
);
CREATE TABLE IF NOT EXISTS project_skills (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  skill_id TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_project_id TEXT,
  stages_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, skill_id)
);
CREATE TABLE IF NOT EXISTS llm_calls (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  requirement_id TEXT,
  skill_slug TEXT,
  provider TEXT,
  model TEXT,
  prompt_tokens INTEGER DEFAULT 0,
  completion_tokens INTEGER DEFAULT 0,
  cost REAL DEFAULT 0,
  status TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audits (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  user_id TEXT,
  action TEXT NOT NULL,
  object_type TEXT,
  object_id TEXT,
  before_json TEXT,
  after_json TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS share_links (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  project_id TEXT,
  object_type TEXT,
  object_id TEXT,
  expires_at TEXT,
  created_by TEXT,
  revoked INTEGER DEFAULT 0,
  views INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS exports (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  user_id TEXT,
  type TEXT,
  format TEXT,
  scope_json TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS counters (
  scope TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS dependencies (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  from_req TEXT NOT NULL,
  to_req TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS similarity_ignores (
  requirement_id TEXT NOT NULL,
  similar_id TEXT NOT NULL,
  project_id TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (requirement_id, similar_id)
);
CREATE TABLE IF NOT EXISTS iteration_specs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  iteration_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  mode TEXT DEFAULT 'draft',
  status TEXT DEFAULT 'draft',
  html TEXT,
  markdown TEXT,
  source_json TEXT,
  requirement_count INTEGER DEFAULT 0,
  missing_json TEXT,
  stale INTEGER DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS batch_operations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  iteration_id TEXT,
  target_status TEXT NOT NULL,
  effective_at TEXT,
  scope_json TEXT,
  success_json TEXT,
  failed_json TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS skill_imports (
  id TEXT PRIMARY KEY,
  pack_name TEXT,
  pack_version TEXT,
  file_name TEXT,
  file_size INTEGER,
  skill_count INTEGER DEFAULT 0,
  detail_json TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_messages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  proposal_id TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_proposals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  action TEXT NOT NULL,
  payload_json TEXT,
  diff_json TEXT,
  status TEXT DEFAULT 'pending',
  created_by TEXT,
  created_at TEXT NOT NULL,
  applied_at TEXT,
  result_json TEXT
);
CREATE TABLE IF NOT EXISTS spec_quality_checks (
  id TEXT PRIMARY KEY,
  requirement_id TEXT NOT NULL,
  spec_id TEXT NOT NULL,
  spec_version INTEGER NOT NULL,
  conclusion TEXT NOT NULL,
  findings_json TEXT NOT NULL,
  checks_json TEXT NOT NULL,
  sources_json TEXT NOT NULL,
  skill_slug TEXT,
  skill_version TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_spec_quality_spec ON spec_quality_checks(spec_id, created_at);
CREATE INDEX IF NOT EXISTS idx_spec_quality_req ON spec_quality_checks(requirement_id, created_at);
CREATE INDEX IF NOT EXISTS idx_req_project ON requirements(project_id, status);
CREATE INDEX IF NOT EXISTS idx_events_req ON events(requirement_id, created_at);
CREATE INDEX IF NOT EXISTS idx_versions_req ON requirement_versions(requirement_id, version);
CREATE INDEX IF NOT EXISTS idx_proto_req ON prototypes(requirement_id, version);
CREATE INDEX IF NOT EXISTS idx_spec_req ON specs(requirement_id, version);
CREATE INDEX IF NOT EXISTS idx_sugg_review ON suggestions(review_id, status);
CREATE INDEX IF NOT EXISTS idx_messages_req ON chat_messages(requirement_id, created_at);
CREATE INDEX IF NOT EXISTS idx_project_skills_project ON project_skills(project_id);
CREATE INDEX IF NOT EXISTS idx_project_skills_skill ON project_skills(skill_id);
CREATE INDEX IF NOT EXISTS idx_req_iteration ON requirements(iteration_id);
CREATE INDEX IF NOT EXISTS idx_events_project ON events(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_exports_project ON exports(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_iterations_project ON iterations(project_id, status);
CREATE INDEX IF NOT EXISTS idx_iteration_specs_iteration ON iteration_specs(iteration_id, version);
CREATE INDEX IF NOT EXISTS idx_skills_slug ON skills(slug);
CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status, updated_at);
`)

try { db.exec('ALTER TABLE suggestions ADD COLUMN annotation_ids_json TEXT') } catch { /* 已存在 */ }
// Older databases allowed one flowchart per analysis version. A requirement can
// carry several diagram types for the same version, and every confirm writes a
// new row, so the unique constraint had to go; rebuild the table in place.
const flowchartTable = get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'flowcharts'")
if (flowchartTable && /UNIQUE\s*\(\s*requirement_id\s*,\s*analysis_version\s*\)/i.test(flowchartTable.sql || '')) {
  db.exec(`
    BEGIN;
    CREATE TABLE flowcharts_rebuilt (
      id TEXT PRIMARY KEY,
      requirement_id TEXT NOT NULL,
      analysis_version INTEGER NOT NULL,
      renderer TEXT NOT NULL,
      skill_binding_id TEXT,
      skill_slug TEXT,
      skill_version TEXT,
      source_json TEXT,
      html TEXT NOT NULL,
      html_size INTEGER,
      html_sha256 TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO flowcharts_rebuilt (id, requirement_id, analysis_version, renderer, skill_binding_id, skill_slug, skill_version, source_json, html, html_size, html_sha256, created_by, created_at, updated_at)
      SELECT id, requirement_id, analysis_version, renderer, skill_binding_id, skill_slug, skill_version, source_json, html, html_size, html_sha256, created_by, created_at, updated_at FROM flowcharts;
    DROP TABLE flowcharts;
    ALTER TABLE flowcharts_rebuilt RENAME TO flowcharts;
    COMMIT;
  `)
}

for (const ddl of [
  'ALTER TABLE requirements ADD COLUMN requester_json TEXT',
  'ALTER TABLE requirements ADD COLUMN milestones_json TEXT',
  'ALTER TABLE requirements ADD COLUMN description TEXT',
  'ALTER TABLE requirements ADD COLUMN leads_json TEXT',
  'ALTER TABLE iterations ADD COLUMN code TEXT',
  'ALTER TABLE events ADD COLUMN effective_at TEXT',
  'ALTER TABLE events ADD COLUMN batch_id TEXT',
  'ALTER TABLE project_messages ADD COLUMN created_by TEXT',
  'ALTER TABLE skills ADD COLUMN is_builtin INTEGER DEFAULT 1',
  'ALTER TABLE llm_calls ADD COLUMN stage TEXT',
  'ALTER TABLE llm_calls ADD COLUMN trigger_type TEXT',
  'ALTER TABLE iteration_specs ADD COLUMN skill_binding_id TEXT',
  'ALTER TABLE iteration_specs ADD COLUMN skill_slug TEXT',
  'ALTER TABLE iteration_specs ADD COLUMN skill_version TEXT',
  'ALTER TABLE iteration_specs ADD COLUMN template_hash TEXT',
  'ALTER TABLE iteration_specs ADD COLUMN docx_file TEXT',
  'ALTER TABLE iteration_specs ADD COLUMN docx_size INTEGER',
  'ALTER TABLE iteration_specs ADD COLUMN docx_sha256 TEXT',
  'ALTER TABLE prototypes ADD COLUMN updated_at TEXT',
  'ALTER TABLE prototypes ADD COLUMN design_spec_json TEXT',
  'ALTER TABLE specs ADD COLUMN updated_at TEXT',
  'ALTER TABLE iteration_specs ADD COLUMN updated_at TEXT',
  'ALTER TABLE iteration_specs ADD COLUMN formats_json TEXT',
  'ALTER TABLE batch_operations ADD COLUMN kind TEXT',
  'ALTER TABLE batch_operations ADD COLUMN changes_json TEXT',
  'ALTER TABLE specs ADD COLUMN skill_binding_id TEXT',
  'ALTER TABLE specs ADD COLUMN skill_slug TEXT',
  'ALTER TABLE specs ADD COLUMN skill_version TEXT',
  'ALTER TABLE specs ADD COLUMN template_hash TEXT'
]) {
  try { db.exec(ddl) } catch { /* 已存在 */ }
}

db.exec(`
UPDATE prototypes SET updated_at = created_at WHERE updated_at IS NULL;
UPDATE specs SET updated_at = created_at WHERE updated_at IS NULL;
UPDATE iteration_specs SET updated_at = created_at WHERE updated_at IS NULL;
UPDATE batch_operations SET kind = 'status' WHERE kind IS NULL OR kind = '';
`)

export const now = () => new Date().toISOString()
export const uid = (prefix = '') => prefix + crypto.randomUUID().replace(/-/g, '').slice(0, 20)

export function get(sql, ...params) {
  return db.prepare(sql).get(...params)
}
export function all(sql, ...params) {
  return db.prepare(sql).all(...params)
}
export function run(sql, ...params) {
  return db.prepare(sql).run(...params)
}

export function tx(fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

export function parseJson(value, fallback = null) {
  if (!value) return fallback
  try { return JSON.parse(value) } catch { return fallback }
}

export function nextCounter(scope) {
  const row = get('SELECT value FROM counters WHERE scope = ?', scope)
  const value = (row?.value || 0) + 1
  if (row) run('UPDATE counters SET value = ? WHERE scope = ?', value, scope)
  else run('INSERT INTO counters (scope, value) VALUES (?, ?)', scope, value)
  return value
}

export function logEvent({ projectId, requirementId, type, message, payload, actorId, effectiveAt, batchId }) {
  run(
    'INSERT INTO events (id, project_id, requirement_id, type, message, payload_json, actor_id, effective_at, batch_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    uid('EV-'), projectId || null, requirementId || null, type, message || '', JSON.stringify(payload || {}),
    actorId || null, effectiveAt || null, batchId || null, now()
  )
}

export function audit({ projectId, userId, action, objectType, objectId, before, after, ip }) {
  run(
    'INSERT INTO audits (id, project_id, user_id, action, object_type, object_id, before_json, after_json, ip, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    uid('AUD-'), projectId || null, userId || null, action, objectType || '', objectId || '',
    JSON.stringify(before ?? null), JSON.stringify(after ?? null), ip || '', now()
  )
}

export function notify({ userId, projectId, type, title, body }) {
  run('INSERT INTO notifications (id, user_id, project_id, type, title, body, read, created_at) VALUES (?,?,?,?,?,?,0,?)',
    uid('NTF-'), userId, projectId || null, type || 'info', title, body || '', now())
}

// --- DSH kernel additions ---------------------------------------------------
// Columns and tables that only the plugin edition needs. They are created here
// (instead of a separate migration runner) because a kernel clone must always
// open a valid schema, including databases produced by the old web app.

const KERNEL_TABLES = `
CREATE TABLE IF NOT EXISTS requirement_sessions (
  requirement_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT
);
CREATE TABLE IF NOT EXISTS project_cost (
  project_id TEXT PRIMARY KEY,
  prompt_tokens INTEGER DEFAULT 0,
  completion_tokens INTEGER DEFAULT 0,
  cost_usd REAL DEFAULT 0,
  tokens INTEGER DEFAULT 0,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS legacy_chat (
  id TEXT PRIMARY KEY,
  requirement_id TEXT NOT NULL,
  role TEXT,
  content TEXT,
  proposal_id TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS output_files (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  requirement_id TEXT,
  kind TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  version INTEGER,
  label TEXT,
  rel_path TEXT NOT NULL,
  abs_path TEXT NOT NULL,
  session_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS output_files_ref ON output_files (kind, ref_id, rel_path);
CREATE TABLE IF NOT EXISTS stakeholders (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  position TEXT,
  affiliation TEXT,
  org_id TEXT,
  company TEXT,
  email TEXT,
  phone TEXT,
  tel TEXT,
  im_json TEXT,
  responsibility TEXT,
  type TEXT,
  source TEXT,
  sources_json TEXT,
  aliases_json TEXT,
  ambiguous INTEGER NOT NULL DEFAULT 0,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  confirmed INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS stakeholders_name ON stakeholders (project_id, name, IFNULL(email, ''), IFNULL(phone, ''));
CREATE TABLE IF NOT EXISTS stakeholder_history (
  id TEXT PRIMARY KEY,
  stakeholder_id TEXT NOT NULL,
  field TEXT NOT NULL,
  before TEXT,
  after TEXT,
  actor_id TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS status_definitions (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  name TEXT NOT NULL,
  stage TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  terminal INTEGER NOT NULL DEFAULT 0,
  rollback_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS status_definitions_name ON status_definitions (IFNULL(project_id, ''), name);
CREATE TABLE IF NOT EXISTS function_docs (
  id TEXT PRIMARY KEY,
  requirement_id TEXT NOT NULL,
  function_id TEXT NOT NULL,
  doc_kind TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  anchor TEXT,
  stale INTEGER NOT NULL DEFAULT 0,
  missing_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS function_id_history (
  id TEXT PRIMARY KEY,
  requirement_id TEXT NOT NULL,
  old_function_id TEXT NOT NULL,
  new_function_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT DEFAULT '',
  description TEXT,
  workspace_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, name)
);
CREATE TABLE IF NOT EXISTS application_sources (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  location TEXT,
  title TEXT,
  license TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  confirmed_at TEXT
);
CREATE TABLE IF NOT EXISTS application_baselines (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  content_path TEXT NOT NULL,
  features_json TEXT,
  sources_json TEXT,
  confirmed_by TEXT,
  confirmed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_memory_docs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  version INTEGER NOT NULL DEFAULT 1,
  summary TEXT,
  content_hash TEXT,
  source_json TEXT,
  confirmed_at TEXT,
  confirmed_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS project_memory_docs_lookup
  ON project_memory_docs (project_id, kind, status);
`

db.exec(KERNEL_TABLES)

// The first revision used (project_id, name); the registry now allows two
// people with the same name when their contact details differ.
try {
  db.exec('DROP INDEX IF EXISTS stakeholders_name')
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS stakeholders_name ON stakeholders (project_id, name, IFNULL(email, ''), IFNULL(phone, ''))")
} catch {
  // older SQLite without expression indexes keeps the previous index
}

const KERNEL_COLUMNS = [
  ['output_files', 'edited_at', 'TEXT'],
  ['output_files', 'edited_by', 'TEXT'],
  ['proposals', 'session_id', 'TEXT'],
  ['proposals', 'call_id', 'TEXT'],
  ['proposals', 'source', "TEXT DEFAULT 'page'"],
  ['proposals', 'decided_by', 'TEXT'],
  ['proposals', 'decided_at', 'TEXT'],
  ['projects', 'type', "TEXT DEFAULT 'product'"],
  ['projects', 'archived_at', 'TEXT'],
  ['projects', 'last_opened_at', 'TEXT'],
  ['iterations', 'updated_at', 'TEXT'],
  ['iterations', 'released_at', 'TEXT'],
  ['iterations', 'closed_at', 'TEXT'],
  ['iterations', 'owner_id', 'TEXT'],
  ['skills', 'content', 'TEXT'],
  ['skills', 'stages_json', "TEXT DEFAULT '[]'"],
  ['skills', 'pack', 'TEXT'],
  ['skills', 'pack_version', 'TEXT'],
  ['skills', 'resource_dir', 'TEXT'],
  ['skills', 'metadata_json', 'TEXT'],
  ['skills', 'source', "TEXT DEFAULT 'builtin'"],
  ['skills', 'updated_at', 'TEXT'],
  ['project_skills', 'updated_at', 'TEXT'],
  ['project_skills', 'materialized_version', 'TEXT'],
  ['project_skills', 'materialized_at', 'TEXT'],
  ['exports', 'title', 'TEXT'],
  ['exports', 'kind', 'TEXT'],
  ['exports', 'requirement_id', 'TEXT'],
  ['exports', 'iteration_id', 'TEXT'],
  ['exports', 'file_path', 'TEXT'],
  ['exports', 'size', 'INTEGER'],
  ['exports', 'sha256', 'TEXT'],
  ['exports', 'status', 'TEXT'],
  ['exports', 'error', 'TEXT'],
  ['exports', 'updated_at', 'TEXT'],
  ['iteration_specs', 'published_at', 'TEXT'],
  ['iteration_specs', 'stale_reason', 'TEXT'],
  // 2026-11-29 project / requirement model
  ['projects', 'parent_project_id', 'TEXT'],
  ['projects', 'kind', "TEXT DEFAULT 'master_platform'"],
  ['projects', 'profile_json', 'TEXT'],
  ['projects', 'workspace_path', 'TEXT'],
  ['requirements', 'level', "TEXT DEFAULT 'story'"],
  ['requirements', 'parent_requirement_id', 'TEXT'],
  ['requirements', 'decomposed_at', 'TEXT'],
  ['requirements', 'epic_json', 'TEXT'],
  ['requirements', 'status_id', 'TEXT'],
  ['requirements', 'submit_enterprise', 'TEXT'],
  ['requirements', 'submit_department', 'TEXT'],
  ['requirements', 'submitter_name', 'TEXT'],
  ['requirements', 'submitter_position', 'TEXT'],
  ['requirements', 'submitted_at', 'TEXT'],
  ['requirements', 'submitter_stakeholder_id', 'TEXT'],
  ['requirements', 'roles_json', 'TEXT'],
  ['requirements', 'analysis_fields_json', 'TEXT'],
  ['iterations', 'purpose', 'TEXT'],
  ['iterations', 'scope_json', 'TEXT'],
  ['iterations', 'roles_json', 'TEXT'],
  ['output_files', 'function_id', 'TEXT'],
  ['output_files', 'content_hash', 'TEXT'],
  ['output_files', 'generated_from', 'TEXT'],
  ['requirement_sessions', 'mode', "TEXT DEFAULT 'new'"],
  ['requirement_sessions', 'model_override', 'TEXT'],
  ['requirement_sessions', 'cwd', 'TEXT'],
  ['prototypes', 'skill_trace_json', 'TEXT'],
  ['specs', 'skill_slug', 'TEXT'],
  ['specs', 'skill_version', 'TEXT'],
  ['project_memory_docs', 'application_id', 'TEXT'],
]

for (const [table, column, type] of KERNEL_COLUMNS) {
  try {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  } catch {
    // column already present
  }
}

// Application-level memory: NULL keeps the project-level row, each application
// gets its own baseline / design-spec row.
db.exec(`
CREATE INDEX IF NOT EXISTS project_memory_docs_app_lookup
  ON project_memory_docs (project_id, kind, IFNULL(application_id, ''), status);
`)

db.exec(`
UPDATE projects SET type = 'product' WHERE type IS NULL OR type = '';
UPDATE projects SET status = 'active' WHERE status IS NULL OR status = '';
UPDATE iterations SET updated_at = created_at WHERE updated_at IS NULL;
UPDATE skills SET source = CASE WHEN is_builtin = 1 THEN 'builtin' ELSE 'imported' END WHERE source IS NULL OR source = '';
UPDATE skills SET updated_at = created_at WHERE updated_at IS NULL;
UPDATE project_skills SET updated_at = created_at WHERE updated_at IS NULL;
UPDATE exports SET status = 'ready' WHERE status IS NULL OR status = '';
UPDATE exports SET updated_at = created_at WHERE updated_at IS NULL;
`)

// 2026-11-29 project / requirement model: defaults for databases created by the
// old web app, plus a marker so re-running is idempotent and observable.
db.exec(`
UPDATE requirements SET level = 'story' WHERE level IS NULL OR level = '';
UPDATE projects SET kind = 'master_platform' WHERE kind IS NULL OR kind = '';
UPDATE requirement_sessions SET mode = 'new' WHERE mode IS NULL OR mode = '';
-- 2026-12-02 application types became a fixed enum; the old free-form values
-- stay empty until the user picks a type in settings.
UPDATE applications SET type = '' WHERE type IN ('platform', 'application');
`)

// One conversation belongs to one requirement. Existing duplicates cannot be
// resolved automatically, so the index is skipped with a warning and the write
// paths keep their own check as the first line of defence.
try {
  const duplicates = all(
    'SELECT session_id, COUNT(*) AS n FROM requirement_sessions GROUP BY session_id HAVING n > 1',
  )
  if (duplicates.length) {
    console.warn(
      '[pmdesk] requirement_sessions has duplicate session ids; the unique index is skipped until they are resolved:',
      duplicates.map((row) => `${row.session_id} (${row.n})`).join(', '),
    )
  } else {
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS requirement_sessions_session ON requirement_sessions (session_id)')
  }
} catch (error) {
  console.warn('[pmdesk] could not create requirement_sessions_session:', error && error.message)
}

export function backfillProjectWorkspaces() {
  const rows = all("SELECT id, workspace_path FROM projects WHERE workspace_path IS NULL OR workspace_path = ''")
  for (const row of rows) {
    run('UPDATE projects SET workspace_path = ? WHERE id = ?', path.join(dataDir, 'projects', row.id), row.id)
  }
  return rows.length
}

backfillProjectWorkspaces()

try {
  db.exec("INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES ('2026-11-29-project-requirement-model', datetime('now'))")
} catch {
  // migration table is created with the kernel tables above; ignore races
}

try {
  db.exec('CREATE INDEX IF NOT EXISTS idx_exports_requirement ON exports(requirement_id, created_at)')
} catch {
  // column or index already present
}

// Older databases created proposals.requirement_id as NOT NULL. Project-level
// actions (create project) have no requirement, so rebuild the table once.
const proposalRequirementColumn = all('PRAGMA table_info(proposals)').find((column) => column.name === 'requirement_id')
if (proposalRequirementColumn && proposalRequirementColumn.notnull) {
  db.exec('ALTER TABLE proposals RENAME TO proposals_legacy_notnull')
  db.exec(`
    CREATE TABLE proposals (
      id TEXT PRIMARY KEY,
      requirement_id TEXT,
      action TEXT NOT NULL,
      payload_json TEXT,
      diff_json TEXT,
      status TEXT DEFAULT 'pending',
      created_by TEXT,
      created_at TEXT NOT NULL,
      applied_at TEXT
    )
  `)
  db.exec(`
    INSERT INTO proposals (id, requirement_id, action, payload_json, diff_json, status, created_by, created_at, applied_at, session_id, call_id, source, decided_by, decided_at)
    SELECT id, requirement_id, action, payload_json, diff_json, status, created_by, created_at, applied_at, session_id, call_id, source, decided_by, decided_at
    FROM proposals_legacy_notnull
  `)
  db.exec('DROP TABLE proposals_legacy_notnull')
}

export function tableColumns(table) {
  return all(`PRAGMA table_info(${table})`).map(row => row.name)
}
