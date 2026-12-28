// suggestVendor.ts
// Suggests a supplier profile from titles already in the catalogue whose ISBN
// starts the same way. ISBN prefixes belong to publishers, so neighbours usually
// share a supplier. It is only ever a suggestion.

import { searchVariants } from '../../api/supplyChainApi'
import { orderingProfile } from '../../hooks/useSupplierProfiles'

export interface VendorSuggestion { name: string; sure: boolean }

const cache = new Map<string, Promise<string[]>>()

/** Supplier profile IDs of catalogue titles under an ISBN prefix. */
function suppliersFor(prefix: string): Promise<string[]> {
  let hit = cache.get(prefix)
  if (!hit) {
    hit = searchVariants(prefix).then(found => found.flatMap(v =>
      v.isbn?.startsWith(prefix) && v.party_id && !v.is_wholesaler ? [v.party_id] : []))
    hit.catch(() => cache.delete(prefix))
    cache.set(prefix, hit)
  }
  return hit
}

export async function suggestVendor(isbn13: string): Promise<VendorSuggestion | null> {
  // Longest prefix first: closer neighbours, but there may be too few of them.
  let suppliers: string[] = []
  for (const length of [9, 8, 7]) {
    suppliers = await suppliersFor(isbn13.slice(0, length))
    if (suppliers.length >= 3) break
  }
  const counts = new Map<string, number>()
  for (const s of suppliers) counts.set(s, (counts.get(s) ?? 0) + 1)
  const top = [...counts].sort((a, b) => b[1] - a[1])[0]
  if (!top) return null
  const profile = await orderingProfile(top[0])
  return profile && { name: profile.name, sure: suppliers.length >= 3 && top[1] / suppliers.length >= 0.8 }
}
