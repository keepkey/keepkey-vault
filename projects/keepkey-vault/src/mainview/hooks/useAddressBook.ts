import { useState, useEffect, useCallback, useRef } from "react"
import { rpcRequest, onRpcMessage } from "../lib/rpc"
import type { AddressBookEntry } from "../../shared/types"

/** Public wallet addresses, contacts and vaults are read locally. Portfolio
 * derivation publishes addressbook-changed when it learns a new address. */
export function useAddressBook(networkId?: string) {
  const [entries, setEntries] = useState<AddressBookEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const revision = useRef(0)

  const refetch = useCallback(async () => {
    const request = ++revision.current
    const current = () => request === revision.current
    setLoading(true)
    try {
      const filter = networkId ? { networkId, limit: 500 } : {}
      const rows = await rpcRequest<AddressBookEntry[]>("listAddressBook", filter, 10000, () => false)
      if (current()) {
        setEntries(rows ?? [])
        setFailed(false)
      }
    } catch {
      // A transient read error must not erase the last good rows.
      if (current()) setFailed(true)
    } finally {
      if (current()) setLoading(false)
    }
  }, [networkId])

  useEffect(() => {
    const changed = onRpcMessage("addressbook-changed", refetch)
    const purged = onRpcMessage("wallet-data-purged", () => {
      setEntries([])
      setFailed(false)
      void refetch()
    })
    void refetch()
    return () => {
      ++revision.current
      changed()
      purged()
    }
  }, [refetch])

  const saveLabel = useCallback((id: string, label: string) =>
    rpcRequest("updateAddressBook", { id, label }, 5000).then(() => {}).catch(() => {}), [])
  const setCosigner = useCallback((id: string, cosigner: boolean) =>
    rpcRequest("updateAddressBook", { id, cosigner }, 5000).then(() => {}).catch(() => {}), [])
  const remove = useCallback((id: string) =>
    rpcRequest("deleteAddressBook", { id }, 5000).then(() => {}).catch(() => {}), [])

  return { entries, loading, failed, refetch, saveLabel, setCosigner, remove }
}
