import fs from 'node:fs'
let t = fs.readFileSync('test/api.test.mjs', 'utf8')
t = t.replace("  const created = await call('POST', '/projects/P-DEMO/requirements', { title: '档案页', sourceText: '需要一份完整档案' })", "  const project = await call('POST', '/projects', { name: '档案项目', code: 'DOS' + Math.floor(Math.random() * 900 + 100) })\n  const created = await call('POST', `/projects/${project.body.project.id}/requirements`, { title: '档案页', sourceText: '需要一份完整档案' })")
fs.writeFileSync('test/api.test.mjs', t)
console.log('ok')
