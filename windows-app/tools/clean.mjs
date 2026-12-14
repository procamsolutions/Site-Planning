// Start every build from an empty output folder, so nothing stale gets packaged.
import { rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
rmSync(join(root, 'out'), { recursive: true, force: true })
