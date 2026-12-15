// If drawing the window ever fails, show a way back instead of a blank window, and keep the
// project: Reload starts the page again with the project as it was a moment before.
import { Component, useEffect, useState, type ReactNode } from 'react'

/** The open project as file text, set by the workspace; read only to rescue it. */
let snapshot: (() => string) | null = null
export function setProjectSnapshot(get: (() => string) | null): void { snapshot = get }

function currentProjectText(): string | undefined {
  try {
    return snapshot?.()
  } catch {
    return undefined // The main process falls back to the newest text it already has.
  }
}

/** Errors outside React (event handlers, promises) go to the log too. */
export function reportWindowErrors(): void {
  window.addEventListener('error', (event) => window.api.reportError(`${event.message} at ${event.filename}:${event.lineno}`))
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason as unknown
    window.api.reportError(`Unhandled rejection: ${reason instanceof Error ? `${reason.message} ${reason.stack ?? ''}` : String(reason)}`)
  })
}

/** Lets a test check the recovery screen; nothing in the app sends this event. */
export const TEST_FAILURE_EVENT = 'auvren:test-render-failure'
function Tripwire() {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const fail = () => setFailed(true)
    window.addEventListener(TEST_FAILURE_EVENT, fail)
    return () => window.removeEventListener(TEST_FAILURE_EVENT, fail)
  }, [])
  if (failed) throw new Error('Test failure')
  return null
}

interface State { failed: boolean }

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }): void {
    window.api.reportError(`Render failed: ${error.message} ${error.stack ?? ''} ${info.componentStack ?? ''}`.slice(0, 4000))
  }

  render(): ReactNode {
    if (!this.state.failed) return <>{this.props.children}<Tripwire /></>
    return (
      <div className="crash" role="alertdialog" aria-label="Something went wrong">
        <h1>Something went wrong</h1>
        <p>Auvren hit a problem drawing this window. Your project is safe: reloading opens it again as it was a moment ago.</p>
        <button className="primary" autoFocus onClick={() => window.api.reloadWindow(currentProjectText())}>Reload Window</button>
        <p className="hint">If this keeps happening, choose Help › Copy Diagnostics and send it to support.</p>
      </div>
    )
  }
}
