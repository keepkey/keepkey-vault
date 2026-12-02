import { useEffect, useState } from 'react'
import { createConnectivityState } from '../../shared/connectivity'
import { onRpcMessage, rpcRequest } from '../lib/rpc'

/** Probe the selected API without letting a delayed UI bridge declare an outage.
 * Two independent failed probes are required; only one probe runs at a time.
 * `unreachableServer` names the API host when the last failed probe found the
 * network itself up, so the UI does not call a server outage "no network". */
export function useOnline(active: boolean): { online: boolean; unreachableServer?: string } {
  const [online, setOnline] = useState(true)
  const [unreachableServer, setUnreachableServer] = useState<string>()
  useEffect(() => {
    if (!active) { setOnline(true); setUnreachableServer(undefined); return }
    let alive = true, running = false, generation = 0
    const state = createConnectivityState()
    const check = async () => {
      if (running) return
      running = true
      const current = generation
      try {
        const result = await rpcRequest<{online: boolean; host?: string; networkUp?: boolean}>('pingPioneer', {}, 12000)
        if (alive && current === generation) {
          setOnline(state.observe(result.online))
          setUnreachableServer(result.online === false && result.networkUp ? result.host : undefined)
        }
      } catch {
        // RPC/renderer congestion says nothing about internet connectivity.
      } finally { running = false }
    }
    void check()
    const timer = setInterval(() => void check(), 15000)
    const networkChanged = () => { void check() }
    const off = onRpcMessage('pioneer-server-changed', () => {
      generation++; state.reset(); setOnline(true); setUnreachableServer(undefined); void check()
    })
    window.addEventListener('focus', networkChanged)
    window.addEventListener('online', networkChanged)
    window.addEventListener('offline', networkChanged)
    return () => {
      alive = false; generation++; clearInterval(timer); off()
      window.removeEventListener('focus', networkChanged)
      window.removeEventListener('online', networkChanged)
      window.removeEventListener('offline', networkChanged)
    }
  }, [active])
  return { online, unreachableServer }
}
