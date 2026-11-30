/**
 * Local operator identity.
 *
 * DSH is a single-user desktop harness, so the workbench ships one local
 * operator instead of a login form. The role is still explicit: routes accept
 * `x-pmdesk-role` and every gate in the kernel keeps enforcing it. Swapping in
 * a real directory later only means changing `resolveActor`.
 */
import { get, run } from './db.mjs'

export const ROLES = ['admin', 'pm', 'reviewer', 'developer', 'guest']
export const LOCAL_USER_ID = 'U-LOCAL'
export const DEFAULT_ROLE = 'pm'

export const ROLE_LABELS = {
  admin: '管理员',
  pm: '产品经理',
  reviewer: '评审人',
  developer: '开发人员',
  guest: '访客',
}

const ROLE_ALIASES = {
  管理员: 'admin',
  产品经理: 'pm',
  产品负责人: 'pm',
  评审人: 'reviewer',
  研发负责人: 'developer',
  开发人员: 'developer',
  测试负责人: 'developer',
  业务方: 'guest',
  访客: 'guest',
}

export function normalizeRole(role) {
  if (ROLES.includes(role)) return role
  const alias = ROLE_ALIASES[String(role || '').trim()]
  return alias || DEFAULT_ROLE
}

export function resolveActor(role) {
  const safeRole = normalizeRole(role)
  let row = get('SELECT * FROM users WHERE id = ?', LOCAL_USER_ID)
  if (!row) {
    run('INSERT INTO users (id, name, title, role) VALUES (?,?,?,?)', LOCAL_USER_ID, '本机用户', '产品经理', safeRole)
    row = get('SELECT * FROM users WHERE id = ?', LOCAL_USER_ID)
  } else if (row.role !== safeRole) {
    run('UPDATE users SET role = ? WHERE id = ?', safeRole, LOCAL_USER_ID)
  }
  return { id: row.id, name: row.name, role: safeRole, title: row.title || '' }
}

export function ensureBootstrap() {
  const existing = get('SELECT COUNT(*) AS c FROM projects')
  if (existing.c > 0) return { created: false }
  const projectId = 'P-DEMO'
  run(
    'INSERT INTO projects (id, code, name, system_scope_json, created_at, updated_at) VALUES (?,?,?,?,?,?)',
    projectId,
    'DEMO',
    '演示项目',
    JSON.stringify({ applications: ['CRM', 'ERP'] }),
    new Date().toISOString(),
    new Date().toISOString(),
  )
  run('INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?,?,?,?)',
    projectId, LOCAL_USER_ID, 'pm', new Date().toISOString())
  return { created: true, projectId }
}
