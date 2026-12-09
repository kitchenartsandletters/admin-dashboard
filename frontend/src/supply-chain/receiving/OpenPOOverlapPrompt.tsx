// OpenPOOverlapPrompt.tsx
// "These titles are on open PO KAL-xxxx. Receive against it?"
//
// Shown before an ad hoc PO is created (PO builder with "Ad hoc order" on, and
// the receiving entry flow's ad hoc path) when titles on it are still owed on
// an open PO. Receiving such a box ad hoc leaves the real PO unreceived
// (KAL-10292, Dec 2026: four lines received on an ad hoc PO, still open on
// KAL-10292).
//
// Matching is by ISBN across every supplier (POST /api/receiving/match-slip),
// so a distributor-shipped box still finds the publisher's PO. The system never
// picks: the same title can legitimately be a separate order (an old backorder,
// extra copies). Receiving against the open PO is the main action; going ahead
// ad hoc takes a second click and a short reason, which is saved in the new
// PO's notes via separateOrderNote().

import { useState } from 'react'
import { matchSlipToPO } from '../../api/supplyChainApi'

export interface OverlapTitle {
  isbn:  string
  title: string | null
  owed:  number          // still to receive on the open PO line
}

export interface OverlapPO {
  po_id:     string
  po_number: string
  supplier:  string | null
  is_ad_hoc: boolean
  titles:    OverlapTitle[]
}

const normIsbn = (v: string | null | undefined) => (v ?? '').replace(/[^0-9Xx]/g, '').toUpperCase()

// Open POs (submitted / confirmed / partial, not test, not archived) that still
// owe any of these ISBNs, most overlapping first. Throws if the lookup fails;
// callers decide whether to proceed.
export async function findOpenPOOverlap(isbns: string[]): Promise<OverlapPO[]> {
  const wanted = [...new Set(isbns.map(normIsbn).filter(i => i.length >= 10))]
  if (wanted.length === 0) return []
  const res = await matchSlipToPO({ isbns: wanted, quantities: {} })
  const wantedSet = new Set(wanted)
  const out: OverlapPO[] = []
  for (const c of res.candidates) {
    if (c.is_test) continue
    const titles = c.reconciliation
      .filter(r => (r.status === 'matched' || r.status === 'matched_fuzzy') && wantedSet.has(normIsbn(r.isbn)) && r.po_qty > 0)
      .map(r => ({ isbn: normIsbn(r.isbn), title: r.title, owed: r.po_qty }))
    if (titles.length === 0) continue
    out.push({
      po_id: c.po_id, po_number: c.po_number,
      supplier: c.supplier_name ?? c.account_label, is_ad_hoc: c.is_ad_hoc, titles,
    })
  }
  return out.sort((a, b) => b.titles.length - a.titles.length)
}

// The line saved in the new ad hoc PO's notes when staff go ahead anyway.
// Fixed wording so these can be found later: notes ILIKE 'Separate order, not open PO%'.
export function separateOrderNote(overlaps: OverlapPO[], reason: string): string {
  const nums = overlaps.map(o => o.po_number).join(', ')
  return `Separate order, not open PO ${nums}: ${reason.trim()}`
}

const REASON_SUGGESTIONS = ['Separate order', 'Old backorder', 'Extra copies sent']

export default function OpenPOOverlapPrompt({ overlaps, totalTitles, onReceiveAgainst, onSeparate, onCancel, busy }: {
  overlaps:         OverlapPO[]
  totalTitles:      number      // titles on the ad hoc PO, for "3 of 4 titles"
  onReceiveAgainst: (po: OverlapPO) => void
  onSeparate:       (reason: string) => void
  onCancel:         () => void
  busy?:            boolean
}) {
  const [separate, setSeparate] = useState(false)
  const [reason, setReason]     = useState('')
  const one   = overlaps.length === 1
  const first = overlaps[0]
  const reasonOk = reason.trim().length >= 3

  return (
    <div className="space-y-4">
      <div className="px-4 py-3 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20">
        <p className="text-sm font-semibold text-amber-900 dark:text-amber-100">
          {one
            ? <>These titles are on open PO <span className="font-mono">{first.po_number}</span>. Receive against it?</>
            : <>These titles are on {overlaps.length} open POs. Receive against one of them?</>}
        </p>
        <p className="text-xs text-amber-800 dark:text-amber-200 mt-1">
          A new ad hoc PO would leave {one ? 'that order' : 'those orders'} showing as unreceived.
          Check the packing slip or ask whoever placed the order if you're unsure.
        </p>
      </div>

      <div className="space-y-2">
        {overlaps.map(o => (
          <div key={o.po_id} className="border dark:border-gray-700 rounded-lg px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                  <span className="font-mono">{o.po_number}</span>
                  {o.is_ad_hoc && <span className="ml-1.5 text-xs font-normal text-gray-400">ad hoc</span>}
                </p>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                  {o.supplier ?? '—'} · {o.titles.length} of {totalTitles} title{totalTitles !== 1 ? 's' : ''} still owed
                </p>
              </div>
              <button type="button" onClick={() => onReceiveAgainst(o)} disabled={busy}
                className="shrink-0 px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-50 transition-colors">
                Receive against {o.po_number}
              </button>
            </div>
            <ul className="mt-2 space-y-0.5">
              {o.titles.slice(0, 6).map(t => (
                <li key={t.isbn} className="text-[11px] text-gray-500 dark:text-gray-400 truncate">
                  {t.title ?? t.isbn} <span className="font-mono text-gray-400 dark:text-gray-500">· {t.owed} owed</span>
                </li>
              ))}
              {o.titles.length > 6 && <li className="text-[11px] text-gray-400">+{o.titles.length - 6} more</li>}
            </ul>
          </div>
        ))}
      </div>

      {!separate ? (
        <div className="flex items-center justify-between gap-3">
          <button type="button" onClick={onCancel} disabled={busy}
            className="text-sm text-gray-500 dark:text-gray-400 hover:underline disabled:opacity-50">
            ← Back
          </button>
          <button type="button" onClick={() => setSeparate(true)} disabled={busy}
            className="text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:underline disabled:opacity-50">
            No, this box is a separate order
          </button>
        </div>
      ) : (
        <div className="border dark:border-gray-700 rounded-lg px-4 py-3 space-y-2">
          <label className="block text-[10px] uppercase tracking-wider text-gray-400 dark:text-gray-500 font-bold">
            Why is it separate?<span className="text-red-500 ml-0.5">*</span>
          </label>
          <input value={reason} onChange={e => setReason(e.target.value)} autoFocus maxLength={200}
            placeholder="e.g. old backorder from September"
            className="w-full px-3 py-2 border rounded text-sm bg-white dark:bg-gray-800 dark:text-white dark:border-gray-600 focus:ring-2 focus:ring-blue-500 outline-none" />
          <div className="flex flex-wrap gap-1.5">
            {REASON_SUGGESTIONS.map(s => (
              <button key={s} type="button" onClick={() => setReason(s)}
                className="px-2 py-0.5 rounded-full border border-gray-300 dark:border-gray-600 text-[11px] text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800">
                {s}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-gray-400 dark:text-gray-500">Saved in the new PO's notes. {one ? first.po_number : 'The open POs'} stay{one ? 's' : ''} as {one ? 'it is' : 'they are'}.</p>
          <div className="flex items-center justify-between gap-3 pt-1">
            <button type="button" onClick={() => setSeparate(false)} disabled={busy}
              className="text-sm text-gray-500 dark:text-gray-400 hover:underline disabled:opacity-50">
              Cancel
            </button>
            <button type="button" onClick={() => onSeparate(reason)} disabled={!reasonOk || busy}
              className="px-3 py-1.5 rounded-md border border-gray-300 dark:border-gray-600 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50">
              {busy ? 'Creating…' : 'Create separate ad hoc PO'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
