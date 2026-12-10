import { defineConfig } from 'vitest/config'

/** Needs macOS and `npm run oracle:build`: runs the Apple app's own decoder. */
export default defineConfig({ test: { include: ['tests/compat/**/*.test.ts'], environment: 'node', testTimeout: 60000 } })
