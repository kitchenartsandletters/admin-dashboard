// useVendorCodes.ts
// The Shopify vendor codes KAL uses, from supply-chain-service. Never hard-code
// this list: a code that supplier_parties doesn't know can't be linked.

import { useEffect, useState } from 'react'
import { fetchSuppliers } from '../api/supplyChainApi'

export interface VendorOption { code: string; name: string }

export function useVendorCodes(): { vendors: VendorOption[]; error: string | null } {
  const [vendors, setVendors] = useState<VendorOption[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    fetchSuppliers({ activeOnly: true })
      .then(parties => {
        if (!live) return
        const byCode = new Map<string, string>()
        for (const p of parties) {
          if (p.is_deprecated) continue
          for (const code of p.shopify_vendor_codes ?? []) if (!byCode.has(code)) byCode.set(code, p.name)
        }
        setVendors([...byCode].map(([code, name]) => ({ code, name }))
          .sort((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code)))
      })
      .catch(e => { if (live) setError(e instanceof Error ? e.message : String(e)) })
    return () => { live = false }
  }, [])

  return { vendors, error }
}
