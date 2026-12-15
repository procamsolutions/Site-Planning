import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  // Main and preload keep only Electron and Node external; pdf-lib is bundled.
  main: { build: { externalizeDeps: false } },
  preload: {
    // Sandboxed preload scripts must be CommonJS.
    build: { externalizeDeps: false, rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
  },
  // Minified: the window's script is parsed at every launch.
  renderer: { plugins: [react()], build: { minify: true } },
})
