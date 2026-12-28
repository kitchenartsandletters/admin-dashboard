// usePublisherSuppliers.ts
// The saved list of which supplier each Edelweiss publisher is ordered from. It
// lives in supply-chain-service and is shared by everyone. When it can't be
// reached the import still works, on suggestions from similar ISBNs.

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  fetchPublisherChoices, lookupPublishers, savePublisherSupplier,
  type PublisherMatch, type PublisherSupplier,
} from '../../api/supplyChainApi'

const LOOKUP_LIMIT = 1000

export interface FoundSupplier {
  vendor: string
  /** From the parent publisher, because the list doesn't know the imprint. */
  viaParent: boolean
}

/** What the list says about a title: a supplier, null for none, undefined while waiting. */
export function supplierFor(
  matches: Map<string, PublisherMatch>, publisher: string, parent: string | undefined,
): FoundSupplier | null | undefined {
  const own = publisher ? matches.get(publisher) : null
  if (own === undefined) return undefined
  if (own?.supplier) return { vendor: own.supplier.vendor, viaParent: false }
  // Any reason but "never heard of it" is a problem staff should settle.
  if (!parent || (own && own.reason !== 'no_match')) return null
  const up = matches.get(parent)
  if (up === undefined) return undefined
  return up.supplier ? { vendor: up.supplier.vendor, viaParent: true } : null
}

export function usePublisherSuppliers(publishers: string[]) {
  /** Answers by publisher name. A publisher is missing until it has one. */
  const [matches, setMatches] = useState<Map<string, PublisherMatch>>(new Map())
  const [choices, setChoices] = useState<PublisherSupplier[]>([])
  const [failed, setFailed] = useState(false)
  const asked = useRef(new Set<string>())

  useEffect(() => {
    fetchPublisherChoices().then(setChoices).catch(() => { /* The full profile list is offered instead. */ })
  }, [])

  useEffect(() => {
    const fresh = [...new Set(publishers)].filter(p => p && !asked.current.has(p)).slice(0, LOOKUP_LIMIT)
    if (!fresh.length) return
    fresh.forEach(p => asked.current.add(p))
    lookupPublishers(fresh)
      .then(results => setMatches(prev => {
        const next = new Map(prev)
        // A pick saved while this was in flight is newer than the answer.
        results.forEach((r, i) => { if (!next.has(fresh[i])) next.set(fresh[i], r) })
        return next
      }))
      .catch(() => setFailed(true))
  }, [publishers])

  const save = useCallback(async (publisher: string, partyId: string): Promise<PublisherSupplier> => {
    const { supplier } = await savePublisherSupplier(publisher, partyId)
    setMatches(prev => new Map(prev).set(publisher, { publisher, source: 'saved', supplier, reason: null, message: null }))
    return supplier
  }, [])

  return { matches, choices, failed, save }
}
