import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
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
  'ALTER TABLE specs ADD COLUMN template_hash TEXT',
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

let txDepth = 0
export function tx(fn) {
  if (txDepth === 0) db.exec('BEGIN IMMEDIATE')
  txDepth += 1
  try {
    const result = fn()
    txDepth -= 1
    if (txDepth === 0) db.exec('COMMIT')
    return result
  } catch (err) {
    txDepth -= 1
    if (txDepth === 0) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // no transaction left to roll back
      }
    }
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
CREATE TABLE IF NOT EXISTS doc_products (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  application_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, rel_path, application_id)
);
CREATE INDEX IF NOT EXISTS doc_products_lookup
  ON doc_products (project_id, rel_path);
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
  ['proposals', 'project_id', 'TEXT'],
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

// Memory proposals become project-scoped: requirement-bound rows take the
// requirement's project, project-only rows (create_project / memory docs)
// carry the project id in their payload.
db.exec(`
UPDATE proposals SET project_id = (
  SELECT r.project_id FROM requirements r WHERE r.id = proposals.requirement_id
) WHERE project_id IS NULL AND requirement_id IS NOT NULL;
UPDATE proposals SET project_id = json_extract(payload_json, '$.projectId')
  WHERE project_id IS NULL
  AND json_extract(payload_json, '$.projectId') IS NOT NULL
  AND json_extract(payload_json, '$.projectId') != '';
`)
db.exec(`
CREATE INDEX IF NOT EXISTS proposals_project_status
  ON proposals (project_id, status);
`)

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

// 2026-12-11-mem-project-memory: fact-level memory (user/project/product scope),
// the feature index built from confirmed baselines, and integration links.
db.exec(`
CREATE TABLE IF NOT EXISTS memory_facts (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  user_id TEXT,
  project_id TEXT,
  application_id TEXT,
  kind TEXT NOT NULL,
  fact_type TEXT NOT NULL,
  subject TEXT,
  predicate TEXT,
  object TEXT,
  statement TEXT NOT NULL,
  source_json TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'proposed',
  freshness TEXT NOT NULL DEFAULT 'fresh',
  conflict_group TEXT,
  content_hash TEXT,
  valid_from TEXT,
  superseded_by TEXT,
  confirmed_by TEXT,
  confirmed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_facts_scope ON memory_facts(scope, status);
CREATE INDEX IF NOT EXISTS idx_memory_facts_project ON memory_facts(project_id, status, kind);
CREATE INDEX IF NOT EXISTS idx_memory_facts_user ON memory_facts(user_id, scope, status);
CREATE INDEX IF NOT EXISTS idx_memory_facts_conflict ON memory_facts(conflict_group);
CREATE TABLE IF NOT EXISTS memory_fact_history (
  id TEXT PRIMARY KEY,
  fact_id TEXT NOT NULL,
  field TEXT NOT NULL,
  before TEXT,
  after TEXT,
  actor_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_fact_history_fact ON memory_fact_history(fact_id, created_at);
CREATE TABLE IF NOT EXISTS application_features (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  application_id TEXT NOT NULL,
  module TEXT,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'implemented',
  source_ref TEXT NOT NULL,
  fact_id TEXT,
  baseline_version INTEGER,
  content_hash TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_application_features_app ON application_features(project_id, application_id, status);
CREATE TABLE IF NOT EXISTS application_links (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  from_application_id TEXT NOT NULL,
  to_application_id TEXT,
  to_system_name TEXT,
  direction TEXT NOT NULL,
  kind TEXT,
  detail TEXT,
  source_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_application_links_app ON application_links(project_id, from_application_id);
`)
try {
  db.exec("INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES ('2026-12-11-mem-project-memory', datetime('now'))")
  // product-scope fact docs live next to the project-scope one; give memory docs an application binding
  const memoryColumns = tableColumns('project_memory_docs').map(row => row.name)
  if (!memoryColumns.includes('application_id')) {
    db.exec('ALTER TABLE project_memory_docs ADD COLUMN application_id TEXT')
    db.exec('CREATE INDEX IF NOT EXISTS idx_project_memory_docs_app ON project_memory_docs(project_id, kind, application_id)')
  }
} catch {
  // migration table is created with the kernel tables above; ignore races
}

// 2026-12-15-memory-docs-out-of-kb: memory-generated documents stay out of the
// knowledge base. The actual cleanup runs at the end of this file, after the
// knowledge tables exist (see enforceMemoryKnowledgeBoundary); this marker only
// records that the migration has been applied.
try {
  db.exec("INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES ('2026-12-15-memory-docs-out-of-kb', datetime('now'))")
} catch {
  // migration table is created with the kernel tables above; ignore races
}

// 2026-12-15-memory-docs-backfill-legacy: files the memory system wrote before
// project_memory_docs existed have no rows, so the cleanup above could not see
// them. Canonical memory file names (项目画像.md, 产品基线-*.md, 设计规范.md)
// identify them without swallowing user uploads that share the design folder.
// Register them (newest per scope active); the knowledge boundary at the end of
// this file then drops their registrations.
export function backfillLegacyMemoryDocs() {
  // Only canonical memory file names qualify: the design folder also holds
  // user-uploaded design materials, so a bare folder match would swallow them.
  const MEMORY_FOLDERS = [
    { folder: '项目画像', kind: 'profile', match: (name) => name === '项目画像.md' },
    { folder: '产品基线', kind: 'baseline', match: (name) => name.startsWith('产品基线-') && name.endsWith('.md') },
    { folder: '设计规范', kind: 'design-spec', match: (name) => name === '设计规范.md' },
  ]
  const stamp = now()
  let inserted = 0
  for (const project of all("SELECT id, workspace_path FROM projects WHERE IFNULL(workspace_path, '') <> ''")) {
    if (!project.workspace_path || !fs.existsSync(project.workspace_path)) continue
    const appIdByCode = new Map(
      all('SELECT id, code FROM applications WHERE project_id = ?', project.id).map((row) => [row.code, row.id]),
    )
    const groups = new Map()
    const collect = (absDir, kind, applicationId, relPrefix, match) => {
      if (!fs.existsSync(absDir)) return
      for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
        if (!entry.isFile() || entry.name.startsWith('.') || !match(entry.name)) continue
        const abs = path.join(absDir, entry.name)
        let mtimeMs = 0
        try { mtimeMs = fs.statSync(abs).mtimeMs } catch { continue }
        const key = `${kind}|${applicationId || ''}`
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push({ kind, applicationId, relPath: relPrefix + entry.name, abs, mtimeMs })
      }
    }
    const root = project.workspace_path
    for (const { folder, kind, match } of MEMORY_FOLDERS) collect(path.join(root, folder), kind, null, `${folder}/`, match)
    const appsDir = path.join(root, '应用管理')
    if (fs.existsSync(appsDir)) {
      for (const app of fs.readdirSync(appsDir, { withFileTypes: true })) {
        if (!app.isDirectory() || app.name.startsWith('.')) continue
        const applicationId = appIdByCode.get(app.name)
        if (!applicationId) continue
        for (const { folder, kind, match } of MEMORY_FOLDERS) {
          collect(path.join(appsDir, app.name, folder), kind, applicationId, `应用管理/${app.name}/${folder}/`, match)
        }
      }
    }
    for (const candidates of groups.values()) {
      candidates.sort((a, b) => a.mtimeMs - b.mtimeMs || a.relPath.localeCompare(b.relPath))
      candidates.forEach((candidate, index) => {
        if (get('SELECT 1 AS one FROM project_memory_docs WHERE project_id = ? AND rel_path = ?', project.id, candidate.relPath)) return
        let contentHash = null
        try {
          contentHash = createHash('sha256').update(fs.readFileSync(candidate.abs, 'utf8'), 'utf8').digest('hex')
        } catch {
          // unreadable file: register without a hash, revision will fail closed
        }
        run(
          `INSERT INTO project_memory_docs (id, project_id, application_id, kind, title, rel_path, status, version, summary, content_hash, source_json, confirmed_at, confirmed_by, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          uid('MEM-LEG-'), project.id, candidate.applicationId || null, candidate.kind,
          candidate.relPath.split('/').pop().replace(/\.md$/i, ''),
          candidate.relPath, index === candidates.length - 1 ? 'active' : 'superseded', index + 1,
          null, contentHash, null, stamp, null, stamp, stamp,
        )
        inserted += 1
      })
    }
  }
  return inserted
}

try {
  db.exec("INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES ('2026-12-15-memory-docs-backfill-legacy', datetime('now'))")
  backfillLegacyMemoryDocs()
} catch {
  // memory tables are created with the kernel tables above; ignore races
}

// 2026-12-11-mem-p1p2: launch write-back proposals (P1) and explicitly
// published org/team memory with dual approval (P2).
db.exec(`
CREATE TABLE IF NOT EXISTS memory_writebacks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  requirement_id TEXT NOT NULL,
  requirement_code TEXT,
  version INTEGER,
  status TEXT NOT NULL DEFAULT 'proposed',
  facts_json TEXT NOT NULL DEFAULT '[]',
  features_json TEXT NOT NULL DEFAULT '[]',
  created_by TEXT,
  created_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_memory_writebacks_req ON memory_writebacks(requirement_id, status);
CREATE TABLE IF NOT EXISTS memory_org_publishes (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  fact_id TEXT NOT NULL,
  statement TEXT NOT NULL,
  published_by TEXT,
  published_by_role TEXT,
  approved_by TEXT,
  approved_by_role TEXT,
  status TEXT NOT NULL DEFAULT 'proposed',
  note TEXT,
  reason TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_memory_org_publishes_status ON memory_org_publishes(status, created_at);
`)
try {
  db.exec("INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES ('2026-12-11-mem-p1p2', datetime('now'))")
} catch {
  // ignore races
}

// 2026-12-11-mem-knowledge-base: source document index, chunks + FTS5 trigram
// full-text search, Wiki pages/jobs/history, QA ledger, knowledge graph, gap
// ledger and cross-project shares. Chunk and page FTS live in the same database
// as the kernel (design decision: no standalone search service).
db.exec(`
CREATE TABLE IF NOT EXISTS knowledge_sources (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  application_id TEXT,
  origin TEXT NOT NULL,
  section TEXT,
  rel_path TEXT NOT NULL,
  title TEXT,
  ext TEXT,
  bytes INTEGER,
  content_hash TEXT NOT NULL,
  extract_status TEXT NOT NULL DEFAULT 'pending',
  extract_error TEXT,
  indexed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_knowledge_sources_project ON knowledge_sources(project_id, origin, extract_status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_knowledge_sources_rel ON knowledge_sources(project_id, rel_path);
CREATE TABLE IF NOT EXISTS knowledge_chunks (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  ord INTEGER NOT NULL,
  heading TEXT,
  text TEXT NOT NULL,
  tokens INTEGER NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_source ON knowledge_chunks(source_id, ord);
CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_chunks_fts USING fts5(
  text, heading, source_id UNINDEXED, chunk_id UNINDEXED,
  tokenize = 'trigram'
);
CREATE TABLE IF NOT EXISTS wiki_pages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  application_id TEXT,
  parent_id TEXT,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  page_type TEXT NOT NULL,
  module TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  version INTEGER NOT NULL DEFAULT 1,
  summary TEXT,
  content_md TEXT NOT NULL,
  citations_json TEXT NOT NULL DEFAULT '[]',
  source_hashes_json TEXT NOT NULL DEFAULT '{}',
  compiled_by TEXT,
  compiled_at TEXT,
  published_by TEXT,
  published_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wiki_pages_project ON wiki_pages(project_id, status, page_type);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wiki_pages_slug ON wiki_pages(project_id, slug);
CREATE VIRTUAL TABLE IF NOT EXISTS wiki_pages_fts USING fts5(
  title, summary, content_md, page_id UNINDEXED,
  tokenize = 'trigram'
);
CREATE TABLE IF NOT EXISTS wiki_links (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  from_page_id TEXT NOT NULL,
  to_page_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'related',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wiki_links_from ON wiki_links(from_page_id);
CREATE INDEX IF NOT EXISTS idx_wiki_links_to ON wiki_links(to_page_id);
CREATE TABLE IF NOT EXISTS wiki_page_history (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  content_md TEXT NOT NULL,
  citations_json TEXT NOT NULL DEFAULT '[]',
  source_hashes_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL,
  actor_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wiki_page_history ON wiki_page_history(page_id, version);
CREATE TABLE IF NOT EXISTS wiki_jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  trigger TEXT NOT NULL,
  source_ids_json TEXT NOT NULL DEFAULT '[]',
  page_ids_json TEXT NOT NULL DEFAULT '[]',
  application_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  stats_json TEXT,
  error TEXT,
  session_id TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wiki_jobs_project ON wiki_jobs(project_id, status, created_at);
CREATE TABLE IF NOT EXISTS knowledge_qa (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  application_id TEXT,
  question TEXT NOT NULL,
  answer TEXT,
  citations_json TEXT NOT NULL DEFAULT '[]',
  confidence REAL NOT NULL DEFAULT 0,
  gaps_json TEXT NOT NULL DEFAULT '[]',
  feedback TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_knowledge_qa_project ON knowledge_qa(project_id, created_at);
CREATE TABLE IF NOT EXISTS knowledge_gaps (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  application_id TEXT,
  topic TEXT,
  question TEXT NOT NULL,
  source_qa_id TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  ask_count INTEGER NOT NULL DEFAULT 1,
  closed_by_page_id TEXT,
  closed_by_source_id TEXT,
  created_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_knowledge_gaps_project ON knowledge_gaps(project_id, status);
CREATE TABLE IF NOT EXISTS kg_nodes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  ref_id TEXT,
  meta_json TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_kg_nodes_uniq ON kg_nodes(project_id, type, name);
CREATE TABLE IF NOT EXISTS kg_edges (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  from_node TEXT NOT NULL,
  to_node TEXT NOT NULL,
  relation TEXT NOT NULL,
  evidence TEXT,
  confidence REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_kg_edges_uniq ON kg_edges(project_id, from_node, to_node, relation);
CREATE TABLE IF NOT EXISTS wiki_page_shares (
  id TEXT PRIMARY KEY,
  source_project_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  target_project_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed',
  scope TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_wiki_page_shares_page ON wiki_page_shares(page_id, status);
`)
try {
  db.exec("INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES ('2026-12-11-mem-knowledge-base', datetime('now'))")
} catch {
  // ignore races
}

// 2026-12-14-kb-ux-qa-ontology: conversational QA sessions, job step ledger,
// lightweight ontology (entity/relation controlled vocabularies) and competency
// question (CQ) ledger. Same database, no new runtime dependencies.
db.exec(`
CREATE TABLE IF NOT EXISTS knowledge_ask_conversations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  topic TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ask_conversations_project ON knowledge_ask_conversations(project_id, updated_at);
CREATE TABLE IF NOT EXISTS knowledge_ask_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  qa_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ask_messages_conv ON knowledge_ask_messages(conversation_id, created_at);
CREATE TABLE IF NOT EXISTS wiki_job_steps (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  detail TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wiki_job_steps_job ON wiki_job_steps(job_id, seq);
CREATE TABLE IF NOT EXISTS ontology_types (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  type TEXT NOT NULL,
  label TEXT NOT NULL,
  page_type TEXT,
  preset INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ontology_types_uniq ON ontology_types(kind, type);
CREATE TABLE IF NOT EXISTS ontology_cqs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_id TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ontology_cqs_project ON ontology_cqs(project_id, status);
`)
const qaColumns = tableColumns('knowledge_qa')
if (!qaColumns.includes('conversation_id')) {
  db.exec('ALTER TABLE knowledge_qa ADD COLUMN conversation_id TEXT')
}
const kbColumns = tableColumns('knowledge_sources')
if (!kbColumns.includes('extractor_version')) {
  db.exec('ALTER TABLE knowledge_sources ADD COLUMN extractor_version INTEGER DEFAULT 1')
}

// 2026-12-15-memory-materials-preview-attachments-home: files attached while
// registering or clarifying a requirement, stored in the 需求原始材料 section.
db.exec(`
CREATE TABLE IF NOT EXISTS requirement_docs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  requirement_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  name TEXT NOT NULL,
  section TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_requirement_docs_req ON requirement_docs(requirement_id, created_at);
`)
// Preset PM-domain ontology: entity types (mapped to the twelve wiki page
// types where applicable) and controlled relation types for the knowledge graph.
const ONTOLOGY_ENTITIES = [
  ['product', '产品', 'overview'], ['application', '应用', 'overview'], ['module', '模块', 'module'],
  ['feature', '功能', 'feature'], ['process', '流程', 'process'], ['rule', '规则', 'rule'],
  ['integration', '集成系统', 'integration'], ['term', '术语', 'term'], ['role', '角色', 'role'],
  ['design_spec', '设计规范', 'design-spec'], ['faq', '常见问题', 'faq'], ['decision', '决策', 'decision'],
  ['unverified', '待核实', 'unverified'], ['document', '文档', null], ['requirement', '需求', null],
  ['page', '页面', null],
]
const ONTOLOGY_RELATIONS = [
  ['contains', '包含'], ['belongs_to', '属于'], ['depends_on', '依赖'], ['integrates_with', '集成'],
  ['implements', '实现'], ['flows_to', '流转到'], ['precedes', '前置'], ['executed_by', '由…执行'],
  ['mentions', '提及'], ['defines', '定义'], ['conflicts_with', '冲突'], ['derived_from', '派生'],
  ['references', '引用'], ['related_to', '相关'],
]
const ontologyInsert = db.prepare('INSERT OR IGNORE INTO ontology_types (id, kind, type, label, page_type, preset, created_at) VALUES (?,?,?,?,?,1,?)')
const ontologyStamp = new Date().toISOString()
for (const [type, label, pageType] of ONTOLOGY_ENTITIES) ontologyInsert.run(`ONT-E-${type}`, 'entity', type, label, pageType, ontologyStamp)
for (const [type, label] of ONTOLOGY_RELATIONS) ontologyInsert.run(`ONT-R-${type}`, 'relation', type, label, null, ontologyStamp)
try {
  db.exec("INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES ('2026-12-14-kb-ux-qa-ontology', datetime('now'))")
} catch {
  // ignore races
}

// Memory-generated documents never stay registered in the knowledge base.
// Runs after every table exists (earlier migration blocks cannot touch the
// knowledge tables created above) and is idempotent, so it also covers rows
// left behind by versions that predate the 2026-12-15 migrations. The rel_path
// condition is correlated per project so equal paths in other projects are
// never touched.
try {
  db.exec(`
    DELETE FROM knowledge_sources WHERE origin = 'memory'
      OR rel_path IN (SELECT rel_path FROM project_memory_docs WHERE project_memory_docs.project_id = knowledge_sources.project_id)
  `)
  db.exec('DELETE FROM knowledge_chunks WHERE source_id NOT IN (SELECT id FROM knowledge_sources)')
  db.exec('DELETE FROM knowledge_chunks_fts WHERE source_id NOT IN (SELECT id FROM knowledge_sources)')
} catch {
  // knowledge tables are created above; ignore races
}

// 2026-12-18-memory-dsh-native-context: session harvest watermarks and the
// raw message log the distillation prompt is grounded on. The watermark only
// moves forward after a successful distill + propose, so a failed harvest can
// retry the same event range.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS session_harvest_state (
      session_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      requirement_id TEXT,
      last_harvested_seq INTEGER NOT NULL DEFAULT -1,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS session_message_log (
      session_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      message_id TEXT,
      turn INTEGER,
      role TEXT NOT NULL,
      text TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (session_id, seq)
    );
    CREATE INDEX IF NOT EXISTS idx_session_message_log_session ON session_message_log(session_id, seq);
  `)
  db.exec("INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES ('2026-12-18-memory-dsh-native-context', datetime('now'))")
} catch {
  // ignore races
}

// 2026-12-18-memory-iteration: iteration-bound memory facts and launch
// write-backs. The column add is guarded so a partial state from an older
// build is repaired, and the indexes keep per-iteration queries cheap.
try {
  const factCols = db.prepare('PRAGMA table_info(memory_facts)').all().map((row) => row.name)
  if (!factCols.includes('iteration_id')) db.exec('ALTER TABLE memory_facts ADD COLUMN iteration_id TEXT')
  const writebackCols = db.prepare('PRAGMA table_info(memory_writebacks)').all().map((row) => row.name)
  if (!writebackCols.includes('iteration_id')) db.exec('ALTER TABLE memory_writebacks ADD COLUMN iteration_id TEXT')
  db.exec('CREATE INDEX IF NOT EXISTS idx_memory_facts_iteration ON memory_facts(iteration_id, status)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_memory_writebacks_iteration ON memory_writebacks(iteration_id, status)')
  db.exec("INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES ('2026-12-18-memory-iteration', datetime('now'))")
} catch {
  // ignore races
}

export function tableColumns(table) {
  return all(`PRAGMA table_info(${table})`).map(row => row.name)
}
