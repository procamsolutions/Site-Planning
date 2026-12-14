// pdf.js needs its character maps, fonts and image decoders as files beside the app.
import { cpSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const target = join(root, 'src/renderer/public/pdfjs')
rmSync(target, { recursive: true, force: true })
for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
  cpSync(join(root, 'node_modules/pdfjs-dist', folder), join(target, folder), { recursive: true })
}
