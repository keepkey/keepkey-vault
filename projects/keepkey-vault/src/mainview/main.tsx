import { Component, StrictMode, type ReactNode } from "react"
import { SupportDialogHost } from "./components/SupportDialog"
import { createRoot } from "react-dom/client"
import { ChakraProvider } from "@chakra-ui/react"
import { system } from "./theme"
import "./index.css"
import "./styles/fonts.css"
import "./styles/tokens.css"
import App from "./App"
import { AppBackground } from "./components/AppBackground"
import { applyAppearance, watchSystemMode } from "./lib/appearance"
import { FiatProvider } from "./lib/fiat-context"
import { DashboardViewProvider } from "./lib/dashboardViewContext"
import i18n from './i18n'

// Global error handler — prevent stray promise rejections from crashing the WebView
window.addEventListener('unhandledrejection', (e) => {
	console.error('[WebView] Unhandled rejection:', e.reason)
	e.preventDefault()
})

// Before the first render, so the saved style never flashes in late.
applyAppearance()
watchSystemMode()

// Last-resort boundary: without it, any render throw blanks the whole window
// with only a minified console error to go on.
class RootBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
	state = { error: null as Error | null }
	static getDerivedStateFromError(error: Error) { return { error } }
	componentDidCatch(error: Error, info: { componentStack?: string | null }) {
		console.error('[WebView] Render crash:', error, info.componentStack)
	}
	render() {
		if (!this.state.error) return this.props.children
		return (
			<div style={{ color: 'var(--text-0)', fontFamily: 'monospace', padding: 24, maxWidth: 640, margin: '10vh auto' }}>
				<h2 style={{ color: 'var(--red-5)' }}>{i18n.t('somethingWentWrong')}</h2>
				<p style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{String(this.state.error?.message ?? this.state.error)}</p>
				<button
					style={{ marginTop: 16, padding: '8px 16px', background: 'var(--gold-fill)', color: 'var(--on-gold)', border: 0, borderRadius: 8, cursor: 'pointer' }}
					onClick={() => location.reload()}
				>
					{i18n.t('reload')}
				</button>
			</div>
		)
	}
}

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<RootBoundary>
			<ChakraProvider value={system}>
				<FiatProvider>
					<DashboardViewProvider>
						<AppBackground />
						<App />
						<SupportDialogHost />
					</DashboardViewProvider>
				</FiatProvider>
			</ChakraProvider>
		</RootBoundary>
	</StrictMode>,
)
