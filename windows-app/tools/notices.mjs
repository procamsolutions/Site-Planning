// Writes build/notices/THIRD-PARTY-NOTICES.txt: every library bundled into the app, with its
// license text. The packages are those the app's source imports, plus everything they depend on.
// Electron's own notices (Chromium and others) ship beside the app as LICENSES.chromium.html.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const root = join(import.meta.dirname, '..')
const modules = join(root, 'node_modules')

function sourceFiles(folder) {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name)
    return statSync(path).isDirectory() ? sourceFiles(path) : /\.(ts|tsx|mjs|js)$/.test(name) ? [path] : []
  })
}

const packageName = (specifier) => specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]

const imported = new Set()
for (const file of sourceFiles(join(root, 'src'))) {
  for (const [, specifier] of readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"]([^'".][^'"]*)['"]/g)) {
    const name = packageName(specifier)
    if (name !== 'electron' && !specifier.startsWith('node:') && existsSync(join(modules, name, 'package.json'))) imported.add(name)
  }
}

/** Finds a package the way Node would from `from` (nested node_modules first). */
function locate(name, from) {
  for (let dir = from; dir.startsWith(root); dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name)
    if (existsSync(join(candidate, 'package.json'))) return candidate
    if (dir === root) break
  }
  return null
}

const found = new Map()
const queue = [...imported].map((name) => [name, join(modules, name)])
while (queue.length) {
  const [name, path] = queue.shift()
  if (!path || found.has(path)) continue
  const manifest = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'))
  found.set(path, manifest)
  for (const dependency of Object.keys(manifest.dependencies ?? {})) queue.push([dependency, locate(dependency, path)])
}

const licenseText = (path) => {
  const file = readdirSync(path).find((n) => /^(licen[cs]e|copying|notice)(\.|$)/i.test(n))
  return file ? readFileSync(join(path, file), 'utf8').trim() : null
}

const entries = [...found.entries()]
  .map(([path, m]) => ({ name: m.name, version: m.version, license: typeof m.license === 'string' ? m.license : m.license?.type ?? 'see package', text: licenseText(path) }))
  .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))

const unique = entries.filter((e, i) => i === 0 || e.name !== entries[i - 1].name || e.version !== entries[i - 1].version)
const lines = [
  'Auvren for Windows includes the following open-source software.',
  'Electron and Chromium notices are in LICENSES.chromium.html beside Auvren.exe.',
  '',
  ...unique.flatMap((e) => ['='.repeat(78), `${e.name} ${e.version} (${e.license})`, '='.repeat(78), e.text ?? `License: ${e.license}`, '']),
]
const out = join(root, 'build/notices')
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'THIRD-PARTY-NOTICES.txt'), lines.join('\n'))
// The same list as data, for tools/audit-bundled.mjs.
writeFileSync(join(out, 'packages.json'), JSON.stringify(unique.map(({ name, version }) => ({ name, version })), null, 2))
console.log(`notices: ${unique.length} packages`)
