/** Only show the amount from this known provider refusal. Other diagnostics
 * may contain RPC hosts, request details or internal gateway errors. */
export function nearMinimum(reason: unknown): string | undefined {
  if (typeof reason !== 'string') return
  const match = /\bminimum swap amount is (\$\d[\d,]*(?:\.\d{1,2})?)(?:\s*[.!]?\s*)$/i.exec(reason)
  if (match && match[1].length <= 16) return `NEAR 1Click requires at least ${match[1]} for this swap.`
}

export function gatewayProviderMessage(message: string, details: any): string {
  if (!Array.isArray(details?.attempts)) return message
  const near = details.attempts.find((a: any) => a?.provider === 'nearIntents' && a.status === 'unavailable')
  const minimum = nearMinimum(near?.reason)
  if (!minimum) return message
  const halted = Array.isArray(details.providers) && details.reason === 'trading_halted'
    ? ['thorchain', 'mayachain'].filter(p => details.providers.includes(p)) : []
  const pause = halted.map(p => p === 'thorchain' ? 'THORChain' : 'MayaChain').join(' and ')
  return pause ? `${pause} reported a trading pause for this pair. ${minimum}` : `No quote for this amount. ${minimum}`
}

const TRON_NATIVE = 'tron:0x2b6653dc/slip44:195'
const TRON_USDT = 'tron:0x2b6653dc/token:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
const PUBLIC_TRON_ADDRESS = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'

/** Older gateways return only the halt headline. Check the exact amount
 * anonymously on this pair. A dry quote is diagnostic and cannot be executed. */
export async function explainTronHalt(message: string, params: {fromCaip: string; toCaip: string; amount: string},
  slippageBps: number, fetcher: typeof fetch = fetch): Promise<string> {
  if (params.fromCaip !== TRON_NATIVE || params.toCaip !== TRON_USDT ||
      !/^THORChain has paused trading for this route\./i.test(message) || /NEAR 1Click/i.test(message)) return message
  const match = /^(\d{1,12})(?:\.(\d{1,6})0*)?$/.exec(params.amount)
  if (!match) return message
  const amount = BigInt(match[1] + (match[2] || '').padEnd(6, '0')).toString()
  try {
    const response = await fetcher('https://1click.chaindefuser.com/v0/quote', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(3000),
      body: JSON.stringify({ dry: true, swapType: 'EXACT_INPUT', originAsset: 'nep141:tron.omft.near',
        destinationAsset: 'nep141:tron-d28a265909efecdcee7c5028585214ea0b96f015.omft.near',
        depositType: 'ORIGIN_CHAIN', refundType: 'ORIGIN_CHAIN', recipientType: 'DESTINATION_CHAIN',
        amount, slippageTolerance: slippageBps, deadline: new Date(Date.now() + 900000).toISOString(),
        refundTo: PUBLIC_TRON_ADDRESS, recipient: PUBLIC_TRON_ADDRESS }),
    })
    if (response.status === 400) {
      const minimum = nearMinimum((await response.json() as { message?: string }).message)
      if (minimum) return `THORChain reported a trading pause for this pair. ${minimum}`
    }
  } catch { /* A diagnostic failure must preserve the gateway's result. */ }
  return message
}
