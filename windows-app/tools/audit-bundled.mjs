// Fails on a high or critical advisory in code that ships inside the app (the packages in
// build/notices/packages.json, written by tools/notices.mjs). Advisories in build tools that never
// reach customers are listed but don't fail the build. Run after `npm run build`.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const shipped = new Set(JSON.parse(readFileSync(join(root, 'build/notices/packages.json'), 'utf8')).map((p) => p.name))
let report
try {
  report = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['audit', '--json'], { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' })
} catch (error) {
  report = error.stdout // npm audit exits non-zero whenever it finds anything.
}
const vulnerabilities = Object.values(JSON.parse(report).vulnerabilities ?? {})
const serious = vulnerabilities.filter((v) => shipped.has(v.name) && (v.severity === 'high' || v.severity === 'critical'))
for (const v of vulnerabilities) console.log(`${shipped.has(v.name) ? 'SHIPPED' : 'build tool'}  ${v.severity.padEnd(8)} ${v.name}`)
console.log(`${vulnerabilities.length} advisories; ${vulnerabilities.filter((v) => shipped.has(v.name)).length} in shipped code, ${serious.length} of them high or critical.`)
if (serious.length) process.exit(1)
