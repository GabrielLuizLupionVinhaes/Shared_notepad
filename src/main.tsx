import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import { createBridge, setBridge } from './lib/bridge'
import { AppStore } from './state/store'
import { StoreContext } from './state/hooks'
import { App } from './App'

async function boot() {
  const bridge = await createBridge()
  setBridge(bridge)
  const store = new AppStore(bridge)
  // Só no desenvolvimento: as checagens de scripts/screens.mjs usam o store direto.
  if (import.meta.env.DEV) (window as unknown as { __store?: AppStore }).__store = store
  const root = document.getElementById('root')
  if (!root) throw new Error('elemento #root ausente')
  createRoot(root).render(
    <StrictMode>
      <StoreContext.Provider value={store}>
        <App />
      </StoreContext.Provider>
    </StrictMode>,
  )
  await store.init()
}

boot().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err)
  document.body.innerHTML = ''
  const p = document.createElement('p')
  p.style.cssText = 'font-family:system-ui;padding:24px;color:#b3261e'
  p.textContent = `Não foi possível iniciar o Nosso Bloco: ${msg}`
  document.body.appendChild(p)
})
