import fs from 'node:fs'
let v = fs.readFileSync('v2.mjs', 'utf8')
v = v.replace(`  if (parts[0] === 'settings') {
    const scope = parts[1] && parts[1] !== 'global' ? \`project:\${parts[1]}\` : 'global'
    if (method === 'GET') return ok(200, { settings: { ...getSettings(scope), sections: SETTINGS_SECTIONS } })`, `  if (parts[0] === 'settings') {
    const scope = parts[1] && parts[1] !== 'global' ? \`project:\${parts[1]}\` : 'global'
    if (method === 'GET' && parts[2] === 'sections' && parts[3]) {
      const section = SETTINGS_SECTIONS.find((item) => item.id === parts[3])
      if (!section) return fail(400, \`未知的设置分区：\${parts[3]}\`, 'SETTINGS_SECTION_UNKNOWN')
      const settings = getSettings(scope)
      const values = {}
      for (const [key, value] of Object.entries(settings.values || {})) {
        if (key.startsWith(\`\${section.id}.\`)) values[key] = value
      }
      return ok(200, { section, values })
    }
    if (method === 'GET') return ok(200, { settings: { ...getSettings(scope), sections: SETTINGS_SECTIONS } })`)
fs.writeFileSync('v2.mjs', v)
console.log('patched section route')
