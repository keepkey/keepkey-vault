/** One trusted origin for all Magi reads and Hive operations, including SDK providers. */
export const MAGI_GATEWAY = 'https://api.keepkey.info/api/v1'

export async function magiRead(route: string): Promise<any> {
  const response = await fetch(MAGI_GATEWAY + route, {
    redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json' },
  })
  if (!response.ok) throw new Error('KeepKey gateway could not verify the Hive request')
  const data = await response.json() as any
  if (data?.success !== true) throw new Error('Incomplete Hive gateway response')
  return data
}

export function magiAccount(name: string) {
  if (!/^[a-z][a-z0-9.-]{1,14}[a-z0-9]$/.test(name)) throw new Error('Invalid Hive account')
  return encodeURIComponent(name)
}
