import { createRoot } from 'react-dom/client'
import type { DesktopAPI } from '../shared/ipc'
import { App } from './App'
import { loadUnitSystem } from './components/Toolbar'
import './styles.css'
import './overlay.css'

declare global {
  interface Window { api: DesktopAPI }
}

loadUnitSystem()
createRoot(document.getElementById('root')!).render(<App />)
