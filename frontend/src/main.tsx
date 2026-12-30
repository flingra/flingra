import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

const CHUNK_RELOAD_KEY = 'flingra:chunk-reload-at'
const CHUNK_RELOAD_GUARD_MS = 30_000

try {
  const previousAttempt = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY))
  if (previousAttempt && Date.now() - previousAttempt < CHUNK_RELOAD_GUARD_MS) {
    window.setTimeout(
      () => sessionStorage.removeItem(CHUNK_RELOAD_KEY),
      CHUNK_RELOAD_GUARD_MS - (Date.now() - previousAttempt),
    )
  } else {
    sessionStorage.removeItem(CHUNK_RELOAD_KEY)
  }
} catch {
  // Storage may be unavailable; the error boundary still offers a manual reload.
}

window.addEventListener('vite:preloadError', (event) => {
  try {
    const previousAttempt = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY))
    if (previousAttempt && Date.now() - previousAttempt < CHUNK_RELOAD_GUARD_MS) return

    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()))
    event.preventDefault()
    window.location.reload()
  } catch {
    // Let Vite surface the original load error when storage is unavailable.
  }
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
