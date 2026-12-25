import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { LanguageProvider } from './i18n/LanguageProvider'
import { loadEnglishMessages, readLanguage } from './i18n/language'
import { initAnalytics } from './utils/analytics'
import { initChunkErrorRecovery } from './utils/chunkRecovery'
import { initPwaInstallListener, registerServiceWorker } from './utils/pwa'
import { initTheme } from './utils/theme'

initTheme()
initChunkErrorRecovery()
initAnalytics()
initPwaInstallListener()
registerServiceWorker()

if (readLanguage() === 'en') {
  let timeoutId: number | undefined
  try {
    await Promise.race([
      loadEnglishMessages(),
      new Promise<void>((resolve) => {
        timeoutId = window.setTimeout(resolve, 1500)
      }),
    ])
  } catch {
    // LanguageProvider retries/hydrates after mounting.
  } finally {
    if (timeoutId !== undefined) window.clearTimeout(timeoutId)
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LanguageProvider>
      <App />
    </LanguageProvider>
  </StrictMode>,
)
