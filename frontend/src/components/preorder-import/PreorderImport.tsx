// PreorderImport.tsx
// Bulk preorder import: a CSV of ISBNs in, Edelweiss looks each one up, staff
// edit the table, approved rows become Shopify drafts.
//
// Work in progress is kept in localStorage, so a refresh loses nothing. The
// lookup itself runs in edelweiss-service and carries on if this page closes.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ExternalLink, Loader, Upload } from 'lucide-react'
import ModalShell from '../ModalShell'
import { ScApiError, type PublisherMatch } from '../../api/supplyChainApi'
import {
  ImportApiError, cancelLookup, createRow, fetchCollections, fetchLookup, fetchWeights, startLookup,
  type Collection, type WeightSuggestion, type Weights,
} from '../../api/preorderImportApi'
import { findProfile, orderingProfile, useSupplierProfiles } from '../../hooks/useSupplierProfiles'
import CollectionPicker from './CollectionPicker'
import DraftImagesModal from './DraftImagesModal'
import ImportRowModal from './ImportRowModal'
import { saveImprint } from './saveImprint'
import { suggestVendor } from './suggestVendor'
import { supplierFor, usePublisherSuppliers } from './usePublisherSuppliers'
import {
  BINDINGS, FIELD_LABEL, LANGUAGES, cautions, chosenInteriors, createPayload, draftOf, guessSeasonTag, isEditable, mayHaveMoreImages,
  mergeLookup, missingFields, needsImprint, needsStatusCheck, newRow, parseIsbns, stepProblems,
  type FieldKey, type ImportRow, type ParsedIsbns, type RowFields,
} from './importRows'

const STORAGE_KEY = 'preorder-import-v1'
const POLL_MS = 3000
const SAVE_DELAY_MS = 400
/** Interior thumbnails per table row. The details window shows them all. */
const SHOWN_INTERIORS = 5
/** One title at the daily scan's pace. */
const SECONDS_PER_LOOKUP = 16

interface Saved {
  rows: ImportRow[]
  jobId: string | null
  seasonTag: string | null
  coverOnly: boolean
}

function load(): Saved {
  const empty: Saved = { rows: [], jobId: null, seasonTag: null, coverOnly: false }
  try {
    return { ...empty, ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') }
  } catch {
    return empty
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const unanswered = (r: ImportRow) => !r.fields && (r.status === 'pending' || r.status === 'working')

const cell = `w-full px-2 py-1.5 border rounded text-sm bg-white dark:bg-gray-800 dark:text-white
  focus:ring-2 focus:ring-blue-500/20 outline-none disabled:opacity-60`
const tone = (bad: boolean, unsure = false) =>
  bad ? 'border-red-400 dark:border-red-600'
    : unsure ? 'border-amber-400 dark:border-amber-500'
      : 'border-gray-200 dark:border-gray-700'

export default function PreorderImport() {
  const [initial] = useState(load)
  const [rows, setRows] = useState<ImportRow[]>(initial.rows)
  const [jobId, setJobId] = useState<string | null>(initial.jobId)
  // null until staff type one; the guess is used meanwhile.
  const [typedSeason, setTypedSeason] = useState<string | null>(initial.seasonTag)
  const [includeInteriors, setIncludeInteriors] = useState(!initial.coverOnly)

  const [parsed, setParsed] = useState<ParsedIsbns | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [openIsbn, setOpenIsbn] = useState<string | null>(null)
  const [imagesIsbn, setImagesIsbn] = useState<string | null>(null)
  /** Titles whose collections are being picked. */
  const [picking, setPicking] = useState<string[] | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [writing, setWriting] = useState<{ done: number; total: number } | null>(null)
  /** Titles whose imprint is being sent. */
  const [sending, setSending] = useState<Set<string>>(new Set())
  const [collections, setCollections] = useState<Collection[]>([])
  const [collectionsError, setCollectionsError] = useState<string | null>(null)

  const { profiles, error: profilesError } = useSupplierProfiles()
  const publishers = useMemo(() => rows.filter(isEditable).flatMap(r => [r.publisher, r.parentPublisher ?? '']), [rows])
  const { matches, choices, failed: listFailed, save: savePublisher } = usePublisherSuppliers(publishers)
  /** Party IDs by Shopify vendor name. */
  const partyIds = useMemo(() => new Map([
    ...profiles.map(p => [p.name, p.id] as const), ...choices.map(c => [c.vendor, c.party_id] as const),
  ]), [profiles, choices])
  const supplierNames = useMemo(() => new Set(partyIds.keys()), [partyIds])
  /** Publishers whose supplier couldn't be saved, and why. */
  const [saveErrors, setSaveErrors] = useState<Record<string, string>>({})
  /** Suppliers with nobody to order from, found when one is picked. */
  const [noAccount, setNoAccount] = useState<Set<string>>(new Set())
  const collectionTitles = useMemo(() => new Map(collections.map(c => [c.id, c.title])), [collections])
  const seasonTag = typedSeason ?? guessSeasonTag(rows)
  const today = new Date().toLocaleDateString('en-CA')     // YYYY-MM-DD, local time

  const patchRow = useCallback((isbn: string, patch: Partial<ImportRow>) => {
    setRows(prev => prev.map(r => (r.isbn13 === isbn ? { ...r, ...patch } : r)))
  }, [])

  const patchFields = useCallback((isbn: string, patch: Partial<RowFields>) => {
    setRows(prev => prev.map(r => r.isbn13 === isbn && r.fields
      ? {
          ...r, createError: null, fields: { ...r.fields, ...patch },
          vendorGuess: 'vendor' in patch ? null : r.vendorGuess,
        }
      : r))
  }, [])

  // ── Keep work across refreshes ──
  const [saveFailed, setSaveFailed] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const saved: Saved = { rows, jobId, seasonTag: typedSeason, coverOnly: !includeInteriors }
        localStorage.setItem(STORAGE_KEY, JSON.stringify(saved))
        setSaveFailed(false)
      } catch {
        setSaveFailed(true)
      }
    }, SAVE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [rows, jobId, typedSeason, includeInteriors])

  useEffect(() => {
    fetchCollections().then(setCollections).catch(e => setCollectionsError(message(e)))
  }, [])

  // ── Lookup ──
  const lookup = useCallback(async (isbns: string[]) => {
    if (!isbns.length) return
    setStarting(true)
    setError(null)
    try {
      const job = await startLookup(isbns)
      setRows(prev => mergeLookup(prev, job.rows))
      setJobId(job.job_id)
    } catch (e) {
      setJobId(null)
      setError(`The lookup didn't start: ${message(e)}`)
    } finally {
      setStarting(false)
    }
  }, [])

  const rowsRef = useRef(rows)
  rowsRef.current = rows

  useEffect(() => {
    if (!jobId) return
    let live = true
    let timer = 0
    const poll = async () => {
      try {
        const job = await fetchLookup(jobId)
        if (!live) return
        setError(null)
        setRows(prev => mergeLookup(prev, job.rows))
        if (job.done) { setJobId(null); return }
      } catch (e) {
        if (!live) return
        if (e instanceof ImportApiError && e.status === 404) {
          // The service restarted. Finished titles come back from its cache.
          void lookup(rowsRef.current.filter(unanswered).map(r => r.isbn13))
          setJobId(null)
          return
        }
        setError(`Lost touch with the lookup, still trying: ${message(e)}`)
      }
      timer = window.setTimeout(poll, POLL_MS)
    }
    void poll()
    return () => { live = false; window.clearTimeout(timer) }
  }, [jobId, lookup])

  // ── Suppliers ──
  // Turns a typed name, imprint or old code into the profile we order from.
  const settleVendor = useCallback(async (isbn: string, typed: string): Promise<string | null> => {
    const profile = findProfile(profiles, typed)
    if (!profile) return null
    let name = profile.name
    try {
      const orderFrom = await orderingProfile(profile.id)
      if (orderFrom) name = orderFrom.name
      else setNoAccount(prev => new Set(prev).add(name))
    } catch { /* Can't check the account, so keep the profile that was picked. */ }
    setRows(prev => prev.map(r => r.isbn13 === isbn && r.fields?.vendor === typed && typed !== name
      ? { ...r, fields: { ...r.fields, vendor: name } } : r))
    return name
  }, [profiles])

  /** Saves the supplier for a publisher and gives it to the publisher's other titles that were only guesses. */
  const rememberSupplier = useCallback(async (isbn: string, publisher: string, vendor: string) => {
    const partyId = partyIds.get(vendor)
    if (!publisher || !partyId) return
    setSaveErrors(({ [publisher]: _, ...rest }) => rest)
    try {
      const supplier = await savePublisher(publisher, partyId)
      setRows(prev => prev.map(r => isEditable(r) && r.publisher === publisher
        && (!r.fields!.vendor || r.vendorGuess || (r.isbn13 === isbn && r.fields!.vendor === vendor))
        ? { ...r, vendorGuess: null, fields: { ...r.fields!, vendor: supplier.vendor } } : r))
    } catch (e) {
      setSaveErrors(prev => ({ ...prev, [publisher]: e instanceof ScApiError ? e.text : message(e) }))
    }
  }, [partyIds, savePublisher])

  const pickVendor = async (row: ImportRow, typed: string) => {
    const vendor = await settleVendor(row.isbn13, typed)
    const match = matches.get(row.publisher)
    // The first pick for an unknown publisher is saved. Changing a known one
    // takes a click, because one title can be an exception.
    if (vendor && match && !match.supplier) await rememberSupplier(row.isbn13, row.publisher, vendor)
  }

  // The saved list beats a guess, never a choice staff made.
  useEffect(() => {
    if (!matches.size) return
    setRows(prev => {
      let changed = false
      const next = prev.map(r => {
        if (!isEditable(r) || (r.fields!.vendor && !r.vendorGuess)) return r
        const found = supplierFor(matches, r.publisher, r.parentPublisher)
        if (!found) return r
        const vendorGuess: ImportRow['vendorGuess'] = found.viaParent ? 'likely' : null
        if (r.fields!.vendor === found.vendor && r.vendorGuess === vendorGuess) return r
        changed = true
        return { ...r, vendorGuess, fields: { ...r.fields!, vendor: found.vendor } }
      })
      return changed ? next : prev
    })
  }, [matches, rows])

  // Rows saved before this screen used names still hold codes.
  useEffect(() => {
    if (!profiles.length) return
    for (const r of rowsRef.current) {
      if (isEditable(r) && r.fields!.vendor) void settleVendor(r.isbn13, r.fields!.vendor)
    }
  }, [profiles, settleVendor])

  // For publishers the list doesn't know, suggest from similar ISBNs. Once per title.
  const asked = useRef(new Set<string>())
  useEffect(() => {
    if (!profiles.length) return
    for (const r of rows) {
      if (!isEditable(r) || r.fields!.vendor || asked.current.has(r.isbn13)) continue
      if (!listFailed && supplierFor(matches, r.publisher, r.parentPublisher) !== null) continue
      asked.current.add(r.isbn13)
      suggestVendor(r.isbn13)
        .then(s => {
          if (!s) return
          setRows(prev => prev.map(x => x.isbn13 === r.isbn13 && x.fields && !x.fields.vendor
            ? { ...x, vendorGuess: s.sure ? 'likely' : 'unsure', fields: { ...x.fields, vendor: s.name } }
            : x))
        })
        .catch(() => { /* No suggestion: staff choose the supplier. */ })
    }
  }, [rows, profiles, matches, listFailed])

  // ── Weights ──
  // Edelweiss gives no weight for some titles, so the service estimates one.
  const [weights, setWeights] = useState<Weights>({ suggestions: {}, unread: [] })
  const editableIsbns = rows.filter(isEditable).map(r => r.isbn13).join()
  const needWeight = rows.some(r => isEditable(r) && !r.fields!.weight.trim())
  useEffect(() => {
    if (jobId || !needWeight) return
    let live = true
    fetchWeights(editableIsbns.split(','))
      .then(w => { if (live) setWeights(w) })
      .catch(() => { /* No suggestions: staff type the weight. */ })
    return () => { live = false }
  }, [jobId, needWeight, editableIsbns])

  // ── Actions ──
  const readFile = async (file: File | undefined) => {
    if (!file) return
    setError(null)
    const result = parseIsbns(await file.text())
    setParsed(result)
    const known = new Set(rowsRef.current.map(r => r.isbn13))
    const fresh = result.isbns.filter(i => !known.has(i))
    if (!fresh.length) return
    setRows(prev => [...prev, ...fresh.map(newRow)])
    await lookup([...rowsRef.current.filter(unanswered).map(r => r.isbn13), ...fresh])
  }

  const retry = (isbns: string[]) => {
    setRows(prev => prev.map(r => (isbns.includes(r.isbn13) ? { ...r, status: 'pending', error: null } : r)))
    void lookup(isbns)
  }

  const setCollection = (isbns: string[], id: string, on: boolean) => {
    setRows(prev => prev.map(r => {
      if (!r.fields || !isbns.includes(r.isbn13)) return r
      const others = r.fields.collectionIds.filter(x => x !== id)
      return { ...r, createError: null, fields: { ...r.fields, collectionIds: on ? [...others, id] : others } }
    }))
  }

  const clearAll = () => {
    if (jobId) void cancelLookup(jobId).catch(() => {})
    asked.current.clear()
    setRows([]); setJobId(null); setParsed(null); setTypedSeason(null); setError(null)
  }

  const chosen = rows.filter(r => r.selected && isEditable(r))
  const ready = chosen.filter(r => missingFields(r.fields!, supplierNames).length === 0)

  const sendImprint = async (row: ImportRow) => {
    setSending(prev => new Set(prev).add(row.isbn13))
    try {
      patchRow(row.isbn13, await saveImprint(row))
    } catch (e) {
      patchRow(row.isbn13, {
        created: { ...row.created!, imprintError: e instanceof ScApiError ? e.text : message(e) },
      })
    } finally {
      setSending(prev => new Set([...prev].filter(i => i !== row.isbn13)))
    }
  }

  const sendImprints = async (batch: ImportRow[]) => {
    for (const row of batch) await sendImprint(row)
  }

  const write = async () => {
    setConfirming(false)
    const batch = ready
    setWriting({ done: 0, total: batch.length })
    for (const [i, row] of batch.entries()) {
      try {
        const result = await createRow(createPayload(row, seasonTag, includeInteriors))
        const problems = stepProblems(result.steps)
        if (result.ok) {
          const draft: ImportRow = {
            ...row, selected: false, createError: null,
            created: { adminUrl: result.admin_url, problems, inventoryItemId: result.inventory_item_id },
          }
          patchRow(row.isbn13, draft)
          if (needsImprint(draft)) await sendImprint(draft)
        } else {
          patchRow(row.isbn13, { selected: false, createError: problems.join('. ') || 'Shopify refused it' })
        }
      } catch (e) {
        if (e instanceof ImportApiError && e.status === 409) {
          patchRow(row.isbn13, { selected: false, status: 'exists', existing: e.existing })
        } else {
          patchRow(row.isbn13, { selected: false, createError: message(e) })
        }
      }
      setWriting({ done: i + 1, total: batch.length })
    }
    setWriting(null)
  }

  // ── Render ──
  const answered = rows.filter(r => !unanswered(r)).length
  const failed = rows.filter(r => r.status === 'error' && !r.fields)
  const created = rows.filter(r => r.created).length
  const busy = !!jobId || starting
  const imagesRow = rows.find(r => r.isbn13 === imagesIsbn)
  const imagesDraft = imagesRow && draftOf(imagesRow)
  const open = rows.find(r => r.isbn13 === openIsbn && r.fields)
  const selectable = rows.filter(isEditable)
  const noParent = selectable.filter(r => r.parentPublisher == null)
  const sizeless = needWeight ? selectable.filter(r => weights.unread.includes(r.isbn13)) : []
  const fewImages = selectable.filter(mayHaveMoreImages)
  const unchecked = rows.filter(r => needsStatusCheck(r, Date.now()))
  const unsent = rows.filter(needsImprint)
  const pickingRows = selectable.filter(r => picking?.includes(r.isbn13))

  return (
    <div className="px-4 sm:px-6 py-8">
      <div className="mb-6">
        <h1 className="text-xl font-semibold text-gray-900 dark:text-gray-100">Preorder Import</h1>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">
          Upload a CSV of ISBNs, edit what Edelweiss returns, then create Shopify drafts.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-4 mb-4">
        <label className={`inline-flex items-center gap-2 px-4 py-2 rounded text-sm font-medium text-white
                          ${busy || writing ? 'bg-blue-600/50' : 'bg-blue-600 hover:bg-blue-700 cursor-pointer'}`}>
          <Upload className="w-4 h-4" /> {rows.length ? 'Add another CSV' : 'Choose CSV'}
          <input type="file" accept=".csv,.txt,text/csv,text/plain" className="sr-only"
                 disabled={busy || !!writing}
                 onChange={e => { void readFile(e.target.files?.[0]); e.target.value = '' }} />
        </label>
        {rows.length > 0 && (
          <>
            <label className="text-xs text-gray-600 dark:text-gray-400">
              Season tag
              <input value={seasonTag} onChange={e => setTypedSeason(e.target.value)} disabled={!!writing}
                     placeholder="e.g. ws-2027-preorder"
                     className={`${cell} ${tone(false)} mt-1 !w-52 block`} />
            </label>
            <label className="inline-flex items-center gap-2 pb-2 text-sm text-gray-700 dark:text-gray-300">
              <input type="checkbox" checked={includeInteriors} disabled={!!writing}
                     onChange={e => setIncludeInteriors(e.target.checked)} />
              Include interior images
            </label>
            <button onClick={() => setClearing(true)} disabled={!!writing}
                    className="ml-auto pb-2 text-sm text-gray-500 hover:underline disabled:opacity-50">
              Clear list
            </button>
          </>
        )}
      </div>

      {error && <Notice kind="error">{error}</Notice>}
      {saveFailed && (
        <Notice kind="warn">This browser couldn't save your edits. Keep this page open until you're done.</Notice>
      )}
      {profilesError && (
        <Notice kind="error">Suppliers didn't load, so drafts can't be created. Reload to try again: {profilesError}</Notice>
      )}
      {listFailed && rows.length > 0 && (
        <Notice kind="warn">The saved publisher list didn't load, so suppliers are guessed from similar ISBNs and picks aren't remembered.</Notice>
      )}
      {parsed && (parsed.problems.length > 0 || parsed.duplicates > 0 || parsed.isbns.length === 0) && (
        <Notice kind="warn">
          {parsed.isbns.length} ISBN{parsed.isbns.length === 1 ? '' : 's'} read
          {parsed.duplicates > 0 && `, ${parsed.duplicates} repeated`}.
          {parsed.problems.map(p => <div key={p.line}>Line {p.line} ({p.text}): {p.reason}</div>)}
        </Notice>
      )}

      {rows.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-3 text-sm text-gray-600 dark:text-gray-400">
            {busy ? (
              <span className="inline-flex items-center gap-2" role="status">
                <Loader className="w-4 h-4 animate-spin" />
                {answered < rows.length
                  ? `Looking up ${answered} of ${rows.length}. You can edit titles as they arrive.`
                  : 'Reading Edelweiss again. Your edits are kept.'}
              </span>
            ) : (
              <span role="status">
                {rows.length} title{rows.length === 1 ? '' : 's'}{created > 0 && `, ${created} created`}
              </span>
            )}
            {!busy && failed.length > 0 && (
              <button onClick={() => retry(failed.map(r => r.isbn13))} className="text-blue-600 hover:underline">
                Retry {failed.length} failed
              </button>
            )}
            {!busy && rows.some(unanswered) && (
              <button onClick={() => retry(rows.filter(unanswered).map(r => r.isbn13))}
                      className="text-blue-600 hover:underline">
                Look up the remaining {rows.filter(unanswered).length}
              </button>
            )}
            {!busy && unchecked.length > 0 && (
              <button onClick={() => void lookup(unchecked.map(r => r.isbn13))} disabled={!!writing}
                      className="text-blue-600 hover:underline disabled:opacity-40">
                Check {unchecked.length} title{unchecked.length === 1 ? '' : 's'} for cancellations
                {' '}(about {Math.ceil(unchecked.length * SECONDS_PER_LOOKUP / 60)} min)
              </button>
            )}
            {!busy && noParent.length > 0 && (
              <button onClick={() => void lookup(noParent.map(r => r.isbn13))} disabled={!!writing}
                      className="text-blue-600 hover:underline disabled:opacity-40">
                Check the publisher again for {noParent.length} title{noParent.length === 1 ? '' : 's'}
              </button>
            )}
            {!busy && noParent.length === 0 && fewImages.length > 0 && (
              <button onClick={() => void lookup(fewImages.map(r => r.isbn13))} disabled={!!writing}
                      className="text-blue-600 hover:underline disabled:opacity-40">
                Get all images for {fewImages.length} title{fewImages.length === 1 ? '' : 's'}
                {' '}(about {Math.ceil(fewImages.length * SECONDS_PER_LOOKUP / 60)} min)
              </button>
            )}
            {!busy && noParent.length === 0 && sizeless.length > 0 && (
              <button onClick={() => void lookup(sizeless.map(r => r.isbn13))} disabled={!!writing}
                      className="text-blue-600 hover:underline disabled:opacity-40">
                Read {sizeless.length} book size{sizeless.length === 1 ? '' : 's'} to suggest weights
                (about {Math.ceil(sizeless.length * SECONDS_PER_LOOKUP / 60)} min)
              </button>
            )}
            {!busy && !writing && unsent.length > 0 && (
              <button onClick={() => void sendImprints(unsent)} disabled={sending.size > 0}
                      className="text-blue-600 hover:underline disabled:opacity-40">
                Save the imprint for {unsent.length} draft{unsent.length === 1 ? '' : 's'}
              </button>
            )}
            <div className="ml-auto flex items-center gap-3">
              {chosen.length > 0 && (
                <button onClick={() => setPicking(chosen.map(r => r.isbn13))} disabled={!!writing}
                        className="px-4 py-2 rounded border dark:border-gray-700 text-gray-700 dark:text-gray-300
                                   hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-40">
                  Collections for {chosen.length} selected
                </button>
              )}
              {chosen.length > ready.length && (
                <span className="text-red-600 dark:text-red-400">
                  {chosen.length - ready.length} selected need{chosen.length - ready.length === 1 ? 's' : ''} details
                </span>
              )}
              <button onClick={() => setConfirming(true)} disabled={!ready.length || !!writing}
                      className="px-4 py-2 rounded bg-blue-600 hover:bg-blue-700 text-white font-medium disabled:opacity-40">
                {writing ? `Creating ${Math.min(writing.done + 1, writing.total)} of ${writing.total}…`
                  : `Create ${ready.length} draft${ready.length === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>

          <datalist id="import-suppliers">
            {(choices.length ? choices.map(c => c.vendor) : profiles.map(p => p.name))
              .map(name => <option key={name} value={name} />)}
          </datalist>

          <div className="overflow-x-auto border border-gray-200 dark:border-gray-700 rounded-lg bg-white dark:bg-gray-900">
            <table className="w-full min-w-[900px] table-fixed text-sm">
              <thead>
                <tr className="text-left text-xs text-gray-500 dark:text-gray-400 border-b dark:border-gray-700">
                  <th className="p-2 w-8">
                    <input type="checkbox" aria-label="Select all titles" disabled={!selectable.length || !!writing}
                           checked={selectable.length > 0 && selectable.every(r => r.selected)}
                           onChange={e => {
                             const selected = e.target.checked
                             setRows(prev => prev.map(r => (isEditable(r) ? { ...r, selected } : r)))
                           }} />
                  </th>
                  <th className="p-2 w-24">Images</th>
                  <th className="p-2">Title and author</th>
                  <th className="p-2 w-[21%]">Supplier</th>
                  <th className="p-2 w-28">Price, weight</th>
                  <th className="p-2 w-44">Pub date, binding, language</th>
                  <th className="p-2 w-[17%]">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                {rows.map(row => row.fields && isEditable(row)
                  ? <EditableRow key={row.isbn13} row={row} fields={row.fields} today={today}
                                 includeInteriors={includeInteriors} locked={!!writing}
                                 supplierNames={supplierNames} noAccount={noAccount}
                                 collectionTitles={collectionTitles}
                                 onSelect={selected => patchRow(row.isbn13, { selected })}
                                 onChange={patch => patchFields(row.isbn13, patch)}
                                 suggestedWeight={weights.suggestions[row.isbn13]}
                                 match={matches.get(row.publisher)} saveError={saveErrors[row.publisher]}
                                 onVendorDone={typed => void pickVendor(row, typed)}
                                 onRemember={() => void rememberSupplier(row.isbn13, row.publisher, row.fields!.vendor)}
                                 onCollections={() => setPicking([row.isbn13])}
                                 onOpen={() => setOpenIsbn(row.isbn13)} />
                  : <StatusRow key={row.isbn13} row={row} sending={sending.has(row.isbn13)}
                               locked={!!writing || sending.size > 0} onSaveImprint={() => void sendImprint(row)}
                               onUpdateImages={() => setImagesIsbn(row.isbn13)} />)}
              </tbody>
            </table>
          </div>
        </>
      )}

      {open && isEditable(open) && (
        <ImportRowModal row={open} seasonTag={seasonTag} includeInteriors={includeInteriors}
                        collections={collections} collectionsError={collectionsError}
                        onChange={patch => patchFields(open.isbn13, patch)}
                        onClose={() => setOpenIsbn(null)} />
      )}

      {imagesRow && imagesDraft && (
        <DraftImagesModal key={imagesRow.isbn13} row={imagesRow} {...imagesDraft}
                          onClose={() => setImagesIsbn(null)}
                          onDone={() => imagesRow.created && patchRow(imagesRow.isbn13, {
                            created: {
                              ...imagesRow.created,
                              problems: imagesRow.created.problems.filter(p => !p.startsWith('Images not attached')),
                            },
                          })} />
      )}

      {picking && pickingRows.length > 0 && (
        <ModalShell
          title={pickingRows.length === 1 ? 'Collections' : `Collections for ${pickingRows.length} titles`}
          subtitle={pickingRows.length === 1 ? pickingRows[0].fields!.title : 'Each change applies to all of them.'}
          onClose={() => setPicking(null)}
          footer={({ requestClose }) => (
            <div className="flex justify-end">
              <button onClick={requestClose}
                      className="px-4 py-2 rounded bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium">Done</button>
            </div>
          )}
        >
          <CollectionPicker collections={collections} error={collectionsError}
                            picked={pickingRows.map(r => r.fields!.collectionIds)}
                            onToggle={(id, on) => setCollection(pickingRows.map(r => r.isbn13), id, on)} />
        </ModalShell>
      )}

      {confirming && (
        <ModalShell
          title={`Create ${ready.length} draft${ready.length === 1 ? '' : 's'} in Shopify?`}
          onClose={() => setConfirming(false)}
          footer={({ requestClose }) => (
            <div className="flex justify-end gap-3">
              <button onClick={requestClose} className="px-4 py-2 rounded border dark:border-gray-700 text-sm">Cancel</button>
              <button onClick={() => void write()}
                      className="px-4 py-2 rounded bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium">
                Create drafts
              </button>
            </div>
          )}
        >
          <div className="space-y-3 text-sm">
            <p>
              Drafts aren't visible to customers. Each one sells when out of stock and gets the Preorder collection
              {seasonTag.trim() ? <> and the <strong>{seasonTag.trim()}</strong> tag.</> : '. No season tag is set.'}
            </p>
            {ready.some(r => needsStatusCheck(r, Date.now())) && (
              <p className="text-amber-600 dark:text-amber-400">
                {ready.filter(r => needsStatusCheck(r, Date.now())).length} of these haven't been checked for
                cancellation in the last day. To check first, cancel and click "Check titles for cancellations".
              </p>
            )}
            <ul className="divide-y dark:divide-gray-800">
              {ready.map(r => {
                const notes = cautions(r, today)
                const unsure = r.vendorGuess === 'unsure' || noAccount.has(r.fields!.vendor)
                return (
                  <li key={r.isbn13} className="py-1.5">
                    <div className="flex justify-between gap-3">
                      <span className="truncate">{r.fields!.title}</span>
                      <span className={`shrink-0 ${unsure ? 'text-amber-600 dark:text-amber-400' : 'text-gray-500'}`}>
                        {r.fields!.vendor}{unsure && ' (check)'} · ${r.fields!.price}
                      </span>
                    </div>
                    {notes.length > 0 && <p className="text-xs text-amber-600 dark:text-amber-400">{notes.join('. ')}</p>}
                  </li>
                )
              })}
            </ul>
          </div>
        </ModalShell>
      )}

      {clearing && (
        <ModalShell title="Clear this list?" size="sm" onClose={() => setClearing(false)}
          footer={({ requestClose }) => (
            <div className="flex justify-end gap-3">
              <button onClick={requestClose} className="px-4 py-2 rounded border dark:border-gray-700 text-sm">Keep it</button>
              <button onClick={() => { clearAll(); requestClose() }}
                      className="px-4 py-2 rounded bg-red-600 hover:bg-red-700 text-white text-sm font-medium">Clear list</button>
            </div>
          )}>
          <p className="text-sm">Your edits here are lost. Drafts already created in Shopify stay.</p>
          {unsent.length > 0 && (
            <p className="mt-2 text-sm text-amber-600 dark:text-amber-400">
              {unsent.length} draft{unsent.length === 1 ? ' has' : 's have'} no saved imprint yet. Save {unsent.length === 1 ? 'it' : 'them'} before clearing.
            </p>
          )}
        </ModalShell>
      )}
    </div>
  )
}

// ── Pieces ───────────────────────────────────────────────────────────────────

function Notice({ kind, children }: { kind: 'error' | 'warn'; children: React.ReactNode }) {
  return (
    <div role="alert" className={`mb-4 px-4 py-3 rounded border text-sm ${kind === 'error'
      ? 'border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300'
      : 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300'}`}>
      {children}
    </div>
  )
}

interface EditableRowProps {
  row: ImportRow
  fields: RowFields
  today: string
  includeInteriors: boolean
  locked: boolean
  supplierNames: Set<string>
  noAccount: Set<string>
  collectionTitles: Map<string, string>
  onSelect: (selected: boolean) => void
  onChange: (patch: Partial<RowFields>) => void
  /** What the saved publisher list says, once it has answered. */
  match: PublisherMatch | undefined
  saveError: string | undefined
  suggestedWeight: WeightSuggestion | undefined
  onVendorDone: (typed: string) => void
  onRemember: () => void
  onCollections: () => void
  onOpen: () => void
}

function EditableRow({
  row, fields: f, today, includeInteriors, locked, supplierNames, noAccount, collectionTitles,
  match, saveError, suggestedWeight, onSelect, onChange, onVendorDone, onRemember, onCollections, onOpen,
}: EditableRowProps) {
  const missing = missingFields(f, supplierNames)
  const bad = (k: FieldKey) => missing.includes(k)
  const vendorAtFocus = useRef(f.vendor)
  const interiors = chosenInteriors(row, includeInteriors)
  const notes = [
    ...cautions(row, today),
    ...(noAccount.has(f.vendor) ? [`${f.vendor} has no active ordering account`] : []),
    ...(row.vendorGuess === 'unsure' ? ['Supplier is a guess, please check'] : []),
  ]
  const field = (key: 'author' | 'price' | 'weight', extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <input value={f[key]} disabled={locked} aria-label={`${FIELD_LABEL[key]} for ${row.isbn13}`}
           onChange={e => onChange({ [key]: e.target.value })} className={`${cell} ${tone(bad(key))}`} {...extra} />
  )

  return (
    <tr className="align-top">
      <td className="p-2 pt-4">
        <input type="checkbox" checked={row.selected} disabled={locked}
               aria-label={`Select ${f.title || row.isbn13}`} onChange={e => onSelect(e.target.checked)} />
      </td>
      <td className="p-2">
        <button type="button" onClick={onOpen} disabled={locked} className="block w-20 text-left" aria-label={`Images for ${f.title}`}>
          {row.coverUrl
            ? <img src={row.coverUrl} alt="" loading="lazy" className="h-20 w-auto max-w-full object-contain object-left-top" />
            : <span className="block h-20 w-14 rounded bg-gray-100 dark:bg-gray-800" />}
          {interiors.length > 0 && (
            <span className="grid grid-cols-3 gap-1 mt-1">
              {interiors.slice(0, SHOWN_INTERIORS).map(u => (
                <img key={u} src={u} alt="" loading="lazy" className="h-6 w-6 max-w-none object-cover rounded-sm" />
              ))}
              {interiors.length > SHOWN_INTERIORS && (
                <span className="text-xs text-gray-500 self-center">+{interiors.length - SHOWN_INTERIORS}</span>
              )}
            </span>
          )}
        </button>
        {row.interiorUrls.length > 0 && !includeInteriors && (
          <span className="block mt-1 text-xs text-gray-500">+{row.interiorUrls.length} interior</span>
        )}
      </td>
      <td className="p-2">
        <textarea value={f.title} rows={2} disabled={locked} aria-label={`${FIELD_LABEL.title} for ${row.isbn13}`}
                  onChange={e => onChange({ title: e.target.value.replace(/\s*\n\s*/g, ' ') })}
                  className={`${cell} block resize-none leading-snug ${tone(bad('title'))}`} />
        <div className="mt-1.5">{field('author', { placeholder: 'Author' })}</div>
        <div className="mt-1 text-xs text-gray-500">
          {row.isbn13}
        </div>
        {missing.length > 0 && (
          <div className="text-xs text-red-600 dark:text-red-400">Needs {missing.map(k => FIELD_LABEL[k]).join(', ')}</div>
        )}
        {suggestedWeight && !f.weight.trim() && (
          <div className="text-xs text-gray-500">
            <button type="button" onClick={() => onChange({ weight: String(suggestedWeight.weight_lbs) })} disabled={locked}
                    className="text-blue-600 dark:text-blue-400 hover:underline">
              Use {suggestedWeight.weight_lbs} lb
            </button>
            {' '}({suggestedWeight.size ? `${suggestedWeight.size}, compared with` : 'usual for'} {suggestedWeight.count}{' '}
            {suggestedWeight.compared_with === 'all publishers' ? 'titles from all publishers' : `${suggestedWeight.compared_with} titles`})
          </div>
        )}
        {notes.length > 0 && <div className="text-xs text-amber-600 dark:text-amber-400">{notes.join('. ')}</div>}
        {row.createError && <div className="text-xs text-red-600 dark:text-red-400">Not created: {row.createError}</div>}
      </td>
      <td className="p-2">
        <input value={f.vendor} disabled={locked} list="import-suppliers" placeholder="Supplier name"
               aria-label={`supplier for ${row.isbn13}`} title={f.vendor}
               onChange={e => onChange({ vendor: e.target.value })}
               onFocus={() => { vendorAtFocus.current = f.vendor }}
               onBlur={e => { if (e.target.value !== vendorAtFocus.current) onVendorDone(e.target.value) }}
               className={`${cell} ${tone(bad('vendor'), noAccount.has(f.vendor) || row.vendorGuess === 'unsure')}`} />
        {f.vendor.trim() && supplierNames.size > 0 && bad('vendor') && (
          <div className="mt-1 text-xs text-red-600 dark:text-red-400">Not a supplier profile. Pick one from the list.</div>
        )}
        <div className="mt-1 text-xs text-gray-500">Edelweiss publisher: {row.publisher || '—'}{row.parentPublisher && row.parentPublisher !== row.publisher && ` (${row.parentPublisher})`}
        </div>
        {match && !match.supplier && match.message && !f.vendor.trim() && (
          <div className="mt-1 text-xs text-amber-600 dark:text-amber-400">{match.message}</div>
        )}
        {match && !bad('vendor') && !noAccount.has(f.vendor) && match.supplier?.vendor !== f.vendor && (
          <button type="button" onClick={onRemember} disabled={locked}
                  className="mt-1 text-left text-xs text-blue-600 dark:text-blue-400 hover:underline">
            Always use for {row.publisher}
          </button>
        )}
        {saveError && <div className="mt-1 text-xs text-red-600 dark:text-red-400">Not remembered: {saveError}</div>}
      </td>
      <td className="p-2">
        <div className="flex items-center gap-1.5"><span className="w-3 text-gray-500">$</span>{field('price', { inputMode: 'decimal' })}</div>
        <div className="mt-1.5 flex items-center gap-1.5"><span className="w-3 text-gray-500">lb</span>{field('weight', { inputMode: 'decimal' })}</div>
      </td>
      <td className="p-2">
        <input type="date" value={f.pubDate} disabled={locked} aria-label={`pub date for ${row.isbn13}`}
               onChange={e => onChange({ pubDate: e.target.value })} className={`${cell} ${tone(bad('pubDate'))}`} />
        <select value={f.binding} disabled={locked} aria-label={`binding for ${row.isbn13}`}
                onChange={e => onChange({ binding: e.target.value })} className={`${cell} mt-1.5 ${tone(bad('binding'))}`}>
          <option value="">Choose</option>
          {BINDINGS.map(b => <option key={b}>{b}</option>)}
        </select>
        <select value={f.language} disabled={locked} aria-label={`language for ${row.isbn13}`}
                onChange={e => onChange({ language: e.target.value })} className={`${cell} mt-1.5 ${tone(false)}`}>
          {LANGUAGES.map(l => <option key={l.tag} value={l.tag}>{l.label}</option>)}
        </select>
      </td>
      <td className="p-2 pt-3 space-y-1.5">
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={f.signed} disabled={locked} aria-label={`Signed: ${f.title || row.isbn13}`}
                 onChange={e => onChange({ signed: e.target.checked })} />
          Signed
        </label>
        {f.collectionIds.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {f.collectionIds.map(id => (
              <span key={id} className="px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-800 text-xs text-gray-700 dark:text-gray-300">
                {collectionTitles.get(id) ?? 'Collection'}
              </span>
            ))}
          </div>
        )}
        <button type="button" onClick={onCollections} disabled={locked}
                aria-label={`Collections for ${f.title || row.isbn13}`}
                className="block text-blue-600 dark:text-blue-400 hover:underline">
          {f.collectionIds.length ? 'Change collections' : 'Add collections'}
        </button>
        <button type="button" onClick={onOpen} disabled={locked}
                className="text-blue-600 dark:text-blue-400 hover:underline text-left">Edit details</button>
      </td>
    </tr>
  )
}

const STATUS_TEXT: Partial<Record<ImportRow['status'], string>> = {
  pending: 'Waiting',
  working: 'Looking up…',
  not_found: 'Not on Edelweiss',
  exists: 'Already in Shopify, skipped',
}

/** A title with nothing to edit: waiting, failed, already in Shopify, or created. */
function StatusRow({ row, sending, locked, onSaveImprint, onUpdateImages }: {
  row: ImportRow; sending: boolean; locked: boolean; onSaveImprint: () => void; onUpdateImages: () => void
}) {
  const links = row.created?.adminUrl
    ? [{ product_id: 'created', title: row.fields?.title ?? row.isbn13, status: 'DRAFT', admin_url: row.created.adminUrl }]
    : row.existing
  return (
    <tr className="text-gray-500 dark:text-gray-400">
      <td className="p-2" />
      <td className="p-2">
        {row.coverUrl && <img src={row.coverUrl} alt="" className="h-10 w-auto rounded" />}
      </td>
      <td className="p-2" colSpan={5}>
        <span className="mr-3">{row.isbn13}</span>
        {row.created
          ? <span className="text-green-700 dark:text-green-400">Draft created</span>
          : row.status === 'error'
            ? <span className="text-red-600 dark:text-red-400">Lookup failed: {row.error}</span>
            : row.status === 'cancelled'
              ? <span className="text-red-600 dark:text-red-400">Cancelled by the publisher: {row.fields?.title ?? row.title}</span>
              : <span>{STATUS_TEXT[row.status]}</span>}
        {links.map(p => (
          <a key={p.product_id} href={p.admin_url} target="_blank" rel="noopener noreferrer"
             className="ml-3 inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline">
            {p.title} ({p.status.toLowerCase()}) <ExternalLink className="w-3 h-3" />
          </a>
        ))}
        {draftOf(row) && (
          <button onClick={onUpdateImages} disabled={locked}
                  className="ml-3 text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-40">
            Update images
          </button>
        )}
        {row.created && row.created.problems.length > 0 && (
          <div className="text-xs text-amber-600 dark:text-amber-400">Fix in Shopify: {row.created.problems.join('. ')}</div>
        )}
        {sending
          ? <div className="text-xs">Saving the imprint…</div>
          : needsImprint(row) && (
            <div className="text-xs text-amber-600 dark:text-amber-400">
              Imprint not saved{row.created!.imprintError && `: ${row.created!.imprintError}`}.{' '}
              <button onClick={onSaveImprint} disabled={locked} className="text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-40">
                {row.created!.imprintError ? 'Retry' : 'Save it'}
              </button>
            </div>
          )}
      </td>
    </tr>
  )
}
