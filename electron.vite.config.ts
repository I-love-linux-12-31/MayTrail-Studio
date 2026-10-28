import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

// Electron 22.3.27 — последняя ветка с поддержкой Windows 7 (ТЗ, раздел 7).
// Цели сборки заданы явно: если electron-vite перестанет знать Electron 22,
// он молча соберёт код под новейшую версию, и приложение не запустится на Windows 7.
const NODE_TARGET = 'node16.17'
const CHROME_TARGET = 'chrome108'

const alias = {
  '@shared': resolve('src/shared')
}

export default defineConfig({
  main: {
    resolve: { alias },
    build: { target: NODE_TARGET }
  },
  preload: {
    resolve: { alias },
    build: { target: NODE_TARGET }
  },
  renderer: {
    resolve: { alias },
    plugins: [react()],
    build: { target: CHROME_TARGET }
  }
})
