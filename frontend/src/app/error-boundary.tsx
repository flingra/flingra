import { Component, type ErrorInfo, type ReactNode } from 'react'
import { ErrorState } from '@/components/ui/state-message'

interface Props {
  children: ReactNode
}

interface State {
  hasError: boolean
  recovering: boolean
}

const CHUNK_RETRY_KEY = 'flingra:chunk-load-retries'

function isChunkLoadError(error: Error): boolean {
  const message = error.message.toLowerCase()
  return error instanceof TypeError && (
    message.includes('dynamically imported module') ||
    message.includes('module script') ||
    message.includes('loading chunk')
  )
}

function scheduleChunkReload(): void {
  try {
    const storedAttempts = Number(sessionStorage.getItem(CHUNK_RETRY_KEY) ?? '0')
    const attempts = Number.isInteger(storedAttempts) && storedAttempts >= 0 ? storedAttempts : 0

    sessionStorage.setItem(CHUNK_RETRY_KEY, String(Math.min(attempts + 1, 6)))
    window.setTimeout(
      () => window.location.reload(),
      Math.min(1_000 * 2 ** Math.min(attempts, 5), 30_000),
    )
  } catch {
    return
  }
}

export class AppErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, recovering: false }

  componentDidMount() {
    window.setTimeout(() => {
      try {
        sessionStorage.removeItem(CHUNK_RETRY_KEY)
      } catch {
        // Storage may be unavailable.
      }
    }, 60_000)
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, recovering: isChunkLoadError(error) }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Unhandled application render error', error, info.componentStack)
    if (isChunkLoadError(error)) scheduleChunkReload()
  }

  render() {
    if (this.state.hasError) {
      if (this.state.recovering) return null
      return (
        <div className="mx-auto max-w-lg px-4 py-20">
          <ErrorState
            title="This page hit a snag"
            description="Reload the page to try again. If this keeps happening, contact support from the Help page."
            action={{ label: 'Reload', onClick: () => window.location.reload() }}
          />
        </div>
      )
    }
    return this.props.children
  }
}
