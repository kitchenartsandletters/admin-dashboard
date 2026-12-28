// suggestVendor.ts
// Suggests a vendor code from titles already in the catalogue whose ISBN starts
// the same way. ISBN prefixes belong to publishers, so neighbours usually share
// a vendor. It is only ever a suggestion: big houses use several codes.

import { searchVariants } from '../../api/supplyChainApi'

export interface VendorSuggestion { code: string; sure: boolean }

const cache = new Map<string, Promise<string[]>>()

function vendorsFor(prefix: string): Promise<string[]> {
  let hit = cache.get(prefix)
  if (!hit) {
    hit = searchVariants(prefix).then(found =>
      found.filter(v => v.isbn?.startsWith(prefix) && v.vendor).map(v => v.vendor))
    hit.catch(() => cache.delete(prefix))
    cache.set(prefix, hit)
  }
  return hit
}

export async function suggestVendor(isbn13: string): Promise<VendorSuggestion | null> {
  // Longest prefix first: closer neighbours, but there may be too few of them.
  let vendors: string[] = []
  for (const length of [9, 8, 7]) {
    vendors = await vendorsFor(isbn13.slice(0, length))
    if (vendors.length >= 3) break
  }
  const counts = new Map<string, number>()
  for (const v of vendors) counts.set(v, (counts.get(v) ?? 0) + 1)
  const top = [...counts].sort((a, b) => b[1] - a[1])[0]
  if (!top) return null
  return { code: top[0], sure: vendors.length >= 3 && top[1] / vendors.length >= 0.8 }
}
