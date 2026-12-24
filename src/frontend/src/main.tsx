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
  await loadEnglishMessages().catch(() => {})
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LanguageProvider>
      <App />
    </LanguageProvider>
  </StrictMode>,
)
