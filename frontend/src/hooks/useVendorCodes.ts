// useVendorCodes.ts
// The Shopify vendor codes KAL uses, from supply-chain-service. Never hard-code
// this list: a code that supplier_parties doesn't know can't be linked.

import { useEffect, useState } from 'react'
import { fetchSuppliers } from '../api/supplyChainApi'

/** `name` lists every supplier profile holding the code, the narrowest first. */
export interface VendorOption { code: string; name: string }

export function useVendorCodes(): { vendors: VendorOption[]; error: string | null } {
  const [vendors, setVendors] = useState<VendorOption[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    fetchSuppliers({ activeOnly: true })
      .then(parties => {
        if (!live) return
        // An imprint and its distributor can share a code, such as Random House
        // and Penguin Random House. The one with fewer codes is the imprint.
        const narrowFirst = parties.filter(p => !p.is_deprecated)
          .sort((a, b) => (a.shopify_vendor_codes?.length ?? 0) - (b.shopify_vendor_codes?.length ?? 0))
        const byCode = new Map<string, Set<string>>()
        for (const p of narrowFirst) {
          for (const code of p.shopify_vendor_codes ?? []) byCode.set(code, (byCode.get(code) ?? new Set()).add(p.name))
        }
        setVendors([...byCode].map(([code, names]) => ({ code, name: [...names].join(' / ') }))
          .sort((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code)))
      })
      .catch(e => { if (live) setError(e instanceof Error ? e.message : String(e)) })
    return () => { live = false }
  }, [])

  return { vendors, error }
}
