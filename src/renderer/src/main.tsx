import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import 'leaflet/dist/leaflet.css'
import { App } from './App'
import { initTheme } from './lib/theme'
import './styles/theme.css'
import './styles/base.css'
import './styles/auth.css'
import './styles/routes.css'
import './styles/editor.css'
import './styles/settings.css'

initTheme()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
