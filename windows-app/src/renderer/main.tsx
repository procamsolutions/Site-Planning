import { createRoot } from 'react-dom/client'
import type { DesktopAPI } from '../shared/ipc'
import { App } from './App'
import { loadUnitSystem } from './components/Toolbar'
import { ErrorBoundary, reportWindowErrors } from './components/ErrorBoundary'
import './styles.css'
import './overlay.css'

declare global {
  interface Window { api: DesktopAPI }
}

reportWindowErrors()
loadUnitSystem()
createRoot(document.getElementById('root')!).render(<ErrorBoundary><App /></ErrorBoundary>)
