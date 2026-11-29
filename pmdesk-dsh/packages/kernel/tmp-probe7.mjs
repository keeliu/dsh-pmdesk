import { api, seedUser, store } from './test/helpers.mjs'
seedUser({ id: 'U-PM' })
const h = await api.handleApi({ method: 'GET', pathname: 'health', query: {}, body: null, role: 'pm' })
console.log('health', h.status, JSON.stringify(h.body).slice(0, 200))
console.log('projects', JSON.stringify(store.all('SELECT id, code, kind FROM projects')))
