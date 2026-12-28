// useSupplierProfiles.ts
// Supplier profiles from supply-chain-service, for setting the Shopify vendor on
// new products. New products get the profile's exact name, because reports match
// on it. The short codes (SSN, RDH) stay on older products only: use them to
// find a profile, never write them.

import { useEffect, useState } from 'react'
import { fetchSupplierDetail, fetchSuppliers } from '../api/supplyChainApi'
import { isOrderableParty, type SupplierDetail, type SupplierParty } from '../supply-chain/suppliers/supplierTypes'

export function useSupplierProfiles(): { profiles: SupplierParty[]; error: string | null } {
  const [profiles, setProfiles] = useState<SupplierParty[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    fetchSuppliers({ activeOnly: true })
      .then(parties => {
        if (live) setProfiles(parties.filter(p => !p.is_deprecated).sort((a, b) => a.name.localeCompare(b.name)))
      })
      .catch(e => { if (live) setError(e instanceof Error ? e.message : String(e)) })
    return () => { live = false }
  }, [])

  return { profiles, error }
}

/** "Simon & Schuster" and "simon and schuster" are the same supplier. */
const plain = (s: string) => s.toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** The profile a typed name or old vendor code belongs to. */
export function findProfile(profiles: SupplierParty[], text: string): SupplierParty | undefined {
  const wanted = plain(text)
  if (!wanted) return undefined
  const code = text.trim().toLowerCase()
  return profiles.find(p => plain(p.name) === wanted)
    ?? profiles.find(p => p.shopify_vendor_codes?.some(c => c.toLowerCase() === code))
}

const details = new Map<string, Promise<SupplierDetail>>()

function detail(id: string): Promise<SupplierDetail> {
  let hit = details.get(id)
  if (!hit) {
    hit = fetchSupplierDetail(id)
    hit.catch(() => details.delete(id))
    details.set(id, hit)
  }
  return hit
}

/**
 * The profile POs for this supplier are raised against: itself, or the nearest
 * parent with an active ordering account (Scribner goes to Simon and Schuster).
 * Null when nobody up the line has one.
 */
export async function orderingProfile(partyId: string): Promise<SupplierParty | null> {
  const seen = new Set<string>()
  for (let id: string | null = partyId; id && !seen.has(id);) {
    seen.add(id)
    const d: SupplierDetail = await detail(id)
    if (isOrderableParty(d)) return d.party
    id = d.party.parent_id
  }
  return null
}
