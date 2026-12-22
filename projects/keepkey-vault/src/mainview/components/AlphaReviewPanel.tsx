import { useUiTranslation } from '../i18n/ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AlphaReviewCommand, AlphaReviewStatus, AlphaReport, PublicReview, ReviewScope } from '../../shared/alpha-review'
import { rpcRequest, onRpcMessage } from '../lib/rpc'
import { useDeviceState } from '../hooks/useDeviceState'
import './AlphaReviewPanel.css'

function Oled({ screen }: { screen: PublicReview['screens'][number] }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const context = ref.current?.getContext('2d')
    if (!context) return
    const bytes = atob(screen.pixels)
    if (bytes.length !== 2048) return
    const frame = context.createImageData(256, 64)
    for (let y = 0; y < 64; y++) for (let x = 0; x < 256; x++) {
      const at = (y * 256 + x) * 4
      const lit = bytes.charCodeAt((y >> 3) * 256 + x) & (1 << (y & 7))
      frame.data[at] = frame.data[at + 1] = frame.data[at + 2] = lit ? 255 : 0
      frame.data[at + 3] = 255
    }
    context.putImageData(frame, 0, 0)
  }, [screen])
  return <canvas width={256} height={64} ref={ref} role="img" aria-label={screen.title + ' · ' + screen.body} />
}

export function AlphaResults({ report, showProfiles }: { report: AlphaReport; showProfiles: boolean }) {
  const uiText = useUiTranslation()
  const [index, setIndex] = useState(0)
  const [page, setPage] = useState(0)
  const selected = report.fixtures[index]
  const screen = selected?.screens[page]
  const total = report.profiles.reduce((sum, p) => sum + p.requests, 0)
  return <>
    {showProfiles && report.profiles.length > 0 && <div className="kk-alpha-history">
      <strong>{uiText("Signing requests")} · {total}</strong>
      <p>{uiText("Saved requests are declined at the first prompt. Reaching a screen does not confirm clear signing. Solana probes use disposable signer accounts and are counted separately.")}</p>
      {report.profiles.map(p => <details key={p.channel}>
        <summary>{p.channel} · {uiText("Requests")} · {p.requests}</summary>
        {Object.entries(p.outcomes).map(([k,n]) => <div className="kk-alpha-line" key={k}><span>{k}</span><b>{n}</b></div>)}
        {!!Object.keys(p.fixtureProbes).length && <strong>{uiText("Solana fixture probes")}</strong>}
        {Object.entries(p.fixtureProbes).map(([k,n]) => <div className="kk-alpha-line" key={k}><span>{k}</span><b>{n}</b></div>)}
        <details><summary>{uiText("Request types and outcomes")}</summary>
          {p.groups.map((g,i) => <div className="kk-alpha-line" key={i}><span>{g.family} · {g.profile}
            <small>{g.description} · {g.outcome}</small></span><b>{g.count}</b></div>)}
        </details>
        <details><summary>{uiText("Other records and historical coverage")}</summary>
          <p>{uiText("These tables overlap. They do not represent additional signing requests.")}</p>
          {[p.evidence, p.recordedChecks, p.historicalSources, p.swapProviders, p.cachedDescriptions].map((t, i) =>
            <div key={i}>{Object.entries(t).map(([k,n]) => <div className="kk-alpha-line" key={k}><span>{k}</span><b>{n}</b></div>)}</div>)}
        </details>
      </details>)}
    </div>}
    {selected && screen && <div className="kk-alpha-screens">
      <div className="kk-alpha-line"><strong>{uiText("Public fixtures")}</strong><span>{uiText("Cases")} · {report.fixtures.length} · {uiText("Screens")} · {report.fixtures.reduce((sum, f) => sum + f.screens.length, 0)}</span></div>
      <select aria-label={uiText("Review a fixture")} value={index} onChange={e => { setPage(0); setIndex(Number(e.target.value)) }}>
        {report.fixtures.map((f, i) => <option value={i} key={f.id}>{f.id}</option>)}
      </select>
      <p data-warning={selected.trust === 'No production certificate'}>{selected.trust} · {selected.outcome}</p>
      <Oled screen={screen} />
      <div className="kk-alpha-line">
        <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>{uiText("Previous")}</button>
        <span aria-live="polite">{page + 1} / {selected.screens.length}</span>
        <button type="button" disabled={page + 1 === selected.screens.length} onClick={() => setPage(page + 1)}>{uiText("Next")}</button>
      </div>
      <details><summary>{uiText("Screen text and SHA-256")}</summary>
        <b>{screen.title}</b><pre>{screen.body}</pre><code>{screen.sha256}</code>
      </details>
    </div>}
  </>
}

export function AlphaReviewPanel({ history = false }: { history?: boolean }) {
  const uiText = useUiTranslation()
  const [state, setState] = useState<AlphaReviewStatus>({ state: 'unavailable' })
  const [scope, setScope] = useState<ReviewScope>(history ? 'current' : 'fixtures')
  const [pending, setPending] = useState(false)
  const { deviceId, state: deviceState, isHiddenWallet } = useDeviceState()
  const generation = useRef(0)
  const request = useCallback(async (command: AlphaReviewCommand) => {
    const current = ++generation.current
    if (command.action !== 'status') setPending(true)
    try {
      const result = await rpcRequest<AlphaReviewStatus>('clearsignAlphaReview', command, 10000)
      if (current === generation.current) setState(result)
    } catch {
      if (current === generation.current) setState({ state: 'failed' })
    } finally {
      if (current === generation.current) setPending(false)
    }
  }, [])
  useEffect(() => {
    setState({ state: 'unavailable' })
    void request({ action: 'status' })
    const unsubscribe = onRpcMessage('wallet-data-purged', () => {
      generation.current++
      setState({ state: 'unavailable' })
      setPending(false)
    })
    return () => { generation.current++; unsubscribe() }
  }, [deviceId, deviceState, isHiddenWallet, request])
  useEffect(() => {
    if (state.state !== 'running' || pending) return
    const timer = setTimeout(() => void request({ action: 'status' }), 800)
    return () => clearTimeout(timer)
  }, [state, request, pending])
  if (state.state === 'unavailable') return null
  return <section className="kk-alpha" aria-label={uiText("Offline ClearSign review")}>
    <div className="kk-alpha-line"><strong>{uiText("Offline ClearSign review")}</strong><span>{'7.17 alpha · 007881311'}</span></div>
    <p>{uiText("Uses a disposable emulator. No hardware, network requests or broadcasts.")}</p>
    {state.state === 'running' ? <>
      <div className="kk-alpha-line" role="status"><span>{state.phase} · {state.done} / {state.total}</span>
        <button type="button" disabled={pending} onClick={() => void request({ action: 'cancel' })}>{uiText("Cancel")}</button>
      </div>
      <progress max={state.total || 1} value={state.done} />
    </> : <>
      <div className="kk-alpha-actions">
        {history && <select aria-label={uiText("Review scope")} value={scope} onChange={e => setScope(e.target.value as ReviewScope)}>
          <option value="current">{uiText("This profile and fixtures")}</option>
          <option value="all">{uiText("Dev, stable and canary")}</option>
          <option value="fixtures">{uiText("Public fixtures only")}</option>
        </select>}
        <button type="button" disabled={pending} onClick={() => void request({ action: 'start', scope })}>
          {scope === 'fixtures' ? uiText("Check fixture screens") : uiText("Review history")}
        </button>
      </div>
      {scope !== 'fixtures' && <small>{uiText("Reads signing history for every account in the selected profiles. Declines each saved request and retains counts only.")}</small>}
    </>}
    {state.state === 'failed' && <p role="alert">{uiText("Review stopped. Check the alpha build and profile access, then retry.")}</p>}
    {state.state === 'complete' && <AlphaResults key={state.report.created} report={state.report} showProfiles={history} />}
  </section>
}
