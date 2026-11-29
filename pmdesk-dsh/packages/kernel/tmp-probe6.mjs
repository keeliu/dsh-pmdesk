import { api, seedUser, seedProject } from './test/helpers.mjs'
seedUser({ id: 'U-PM' })
seedProject({ id: 'P-DEMO' })
const r = await api.handleApi({ method: 'POST', pathname: '/projects/P-DEMO/requirements', query: {}, body: { title: '档案页', sourceText: '需要一份完整档案' }, role: 'pm' })
console.log(r.status, JSON.stringify(r.body).slice(0, 400))
