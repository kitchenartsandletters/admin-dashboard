// AlternateTitles.tsx
// "Also supplies": titles whose default supplier is someone else but which this
// supplier may also supply, e.g. an author who drops off copies of a book we
// normally order from its distributor (supply-chain-service
// docs/ALTERNATE_SUPPLIERS.md, migration 074).
//
// An alternate only lets a PO under this supplier carry the title: the PO
// builder's search finds it and the server accepts the line. The title's
// default supplier, its returns and its reporting don't change.

import { useCallback, useEffect, useState } from 'react'
import {
  addAlternateTitle, fetchAlternateTitles, removeAlternateTitle, searchVariants,
  type AlternateTitle, type VariantSearchResult,
} from '../../api/supplyChainApi'
import { errorText } from '../../api/vendorManagementApi'
import { SectionTitle, fmtDate } from './vendorUi'

const card = 'rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 p-4'

interface Props {
  partyId: string
  partyName: string
  /** Retired suppliers can't take new alternates; existing ones can still be removed. */
  canAdd: boolean
  onOpenSupplier: (partyId: string) => void
}

export default function AlternateTitles({ partyId, partyName, canAdd, onOpenSupplier }: Props) {
  const [rows, setRows] = useState<AlternateTitle[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(() => {
    fetchAlternateTitles(partyId)
      .then(r => { setRows(r); setError(null) })
      .catch(e => setError(errorText(e, 'Couldn’t load the titles this supplier also supplies')))
  }, [partyId])

  useEffect(() => { setRows(null); load() }, [load])

  const remove = async (r: AlternateTitle) => {
    setBusy(r.inventory_item_id)
    setError(null)
    try {
      await removeAlternateTitle(partyId, r.inventory_item_id)
      load()
    } catch (e) {
      setError(errorText(e, 'Couldn’t remove the title'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className={card}>
      <SectionTitle right={canAdd && !adding && (
        <button type="button" onClick={() => setAdding(true)}
          className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline">
          + Add title
        </button>
      )}>Also supplies{rows && rows.length > 0 ? ` (${rows.length})` : ''}</SectionTitle>
      <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
        Titles another supplier normally supplies that can also go on a {partyName} PO. Their usual supplier,
        returns and reports don’t change.
      </p>
      {error && (
        <p role="alert" className="mb-2 px-3 py-2 rounded-md border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 text-sm text-red-800 dark:text-red-200">{error}</p>
      )}
      {adding && (
        <AddAlternate partyId={partyId} partyName={partyName}
          existing={new Set((rows ?? []).map(r => r.inventory_item_id))}
          onCancel={() => setAdding(false)}
          onAdded={() => { setAdding(false); load() }} />
      )}
      {rows === null && !error ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">Loading…</p>
      ) : rows && rows.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">None.</p>
      ) : (
        <ul className="divide-y dark:divide-gray-800 text-sm">
          {(rows ?? []).map(r => (
            <li key={r.inventory_item_id} className="py-2 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-medium text-gray-900 dark:text-gray-100">
                  {r.title ?? 'Untitled'} {r.isbn && <span className="font-mono text-xs text-gray-500 dark:text-gray-400">{r.isbn}</span>}
                </p>
                <p className="text-[11px] text-gray-500 dark:text-gray-400">
                  Usually from{' '}
                  {r.default_party_id ? (
                    <button type="button" onClick={() => onOpenSupplier(r.default_party_id!)}
                      className="text-blue-600 dark:text-blue-400 hover:underline">{r.default_party_name ?? 'another supplier'}</button>
                  ) : 'no supplier (not in the catalog)'}
                  {' · added '}{fmtDate(r.created_at)}{r.created_by && ` by ${r.created_by}`}
                  {r.notes && ` · ${r.notes}`}
                </p>
              </div>
              <button type="button" onClick={() => remove(r)} disabled={busy !== null}
                className="shrink-0 text-xs font-semibold text-red-600 dark:text-red-400 hover:underline disabled:opacity-50">
                {busy === r.inventory_item_id ? 'Removing…' : 'Remove'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function AddAlternate({ partyId, partyName, existing, onCancel, onAdded }: {
  partyId: string
  partyName: string
  existing: Set<string>
  onCancel: () => void
  onAdded: () => void
}) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<VariantSearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [picked, setPicked] = useState<VariantSearchResult | null>(null)
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (picked || query.trim().length < 3) { setResults([]); return }
    let live = true
    const t = setTimeout(async () => {
      setSearching(true)
      try {
        const r = await searchVariants(query.trim(), null)
        if (live) setResults(r.filter(v => v.party_id !== partyId).slice(0, 8))
      } catch {
        if (live) setResults([])
      } finally {
        if (live) setSearching(false)
      }
    }, 300)
    return () => { live = false; clearTimeout(t) }
  }, [query, picked, partyId])

  const save = async () => {
    if (!picked) return
    setSaving(true)
    setError(null)
    try {
      await addAlternateTitle(partyId, picked.inventory_item_id, notes.trim() || undefined)
      onAdded()
    } catch (e) {
      setError(errorText(e, 'Couldn’t add the title'))
      setSaving(false)
    }
  }

  const input = 'w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-950 px-3 py-2 text-sm text-gray-900 dark:text-gray-100'

  return (
    <div className="mb-3 rounded-md border border-blue-200 dark:border-blue-900 bg-blue-50/50 dark:bg-blue-950/20 p-3 space-y-2">
      {!picked ? (
        <div>
          <input autoFocus value={query} onChange={e => setQuery(e.target.value)} enterKeyHint="search"
            placeholder="Search the catalog by ISBN or title…" className={input} />
          {searching && <p className="text-xs text-gray-500 mt-1">Searching…</p>}
          {results.length > 0 && (
            <ul className="mt-1 rounded-md border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 divide-y dark:divide-gray-800">
              {results.map(v => {
                const already = existing.has(v.inventory_item_id)
                return (
                  <li key={v.inventory_item_id}>
                    <button type="button" disabled={already} onClick={() => setPicked(v)}
                      className="w-full text-left px-3 py-2 text-sm hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50">
                      <span className="font-medium text-gray-900 dark:text-gray-100">{v.title}</span>{' '}
                      <span className="font-mono text-xs text-gray-500">{v.isbn}</span>
                      {already && <span className="ml-2 text-xs text-gray-500">already listed</span>}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          {!searching && query.trim().length >= 3 && results.length === 0 && (
            <p className="text-xs text-gray-500 mt-1">No catalog titles match. A title has to be in the catalog under its usual supplier first.</p>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-sm text-gray-900 dark:text-gray-100">
            <span className="font-medium">{picked.title}</span> <span className="font-mono text-xs text-gray-500">{picked.isbn}</span>
            <button type="button" onClick={() => setPicked(null)} className="ml-2 text-xs text-blue-600 dark:text-blue-400 hover:underline">change</button>
          </p>
          <input value={notes} onChange={e => setNotes(e.target.value)} placeholder="Note (optional), e.g. author drops off copies"
            className={input} />
          <p className="text-xs text-gray-500 dark:text-gray-400">
            This title can then go on a {partyName} PO. It stays with its usual supplier for returns and reports.
          </p>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      <div className="flex gap-2 justify-end">
        <button type="button" onClick={onCancel}
          className="px-3 py-1.5 rounded-md border border-gray-300 dark:border-gray-700 text-sm text-gray-700 dark:text-gray-200">Cancel</button>
        <button type="button" onClick={save} disabled={!picked || saving}
          className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold disabled:opacity-50">
          {saving ? 'Adding…' : 'Add'}
        </button>
      </div>
    </div>
  )
}
