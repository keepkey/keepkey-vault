export interface NetworkProbe { online: boolean; durationMs: number; checkedAt: number; status?: number; reason?: string; host?: string; networkUp?: boolean }
/** Asked only when the KeepKey server does not answer: if this host answers,
 * the network is up and only the server is unreachable. Its 3 s timeout keeps
 * both probes (8 s + 3 s) inside the UI's 12 s pingPioneer timeout. */
export const FALLBACK_PROBE_URL = 'https://www.cloudflare.com/cdn-cgi/trace'
/** Cloudflare handles this at the edge, avoiding the container, DB and paid
 * providers. On other servers, any HTTP answer still proves reachability. */
export async function probeNetworkReachability(apiBase: string, fetcher: typeof fetch = fetch): Promise<NetworkProbe> {
  const endpoint = new URL('/cdn-cgi/trace', apiBase)
  const startedAt = Date.now()
  try {
    const response = await fetcher(endpoint.href, {method:'HEAD',signal:AbortSignal.timeout(8000)})
    return {online:true,status:response.status,durationMs:Date.now()-startedAt,checkedAt:Date.now()}
  } catch (error) {
    const reason = error instanceof Error?error.name:'network'
    const networkUp = await fetcher(FALLBACK_PROBE_URL, {method:'HEAD',signal:AbortSignal.timeout(3000)}).then(() => true, () => false)
    return {online:false,reason,host:endpoint.host,networkUp,durationMs:Date.now()-startedAt,checkedAt:Date.now()}
  }
}
