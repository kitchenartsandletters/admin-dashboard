// DraftImagesModal.tsx
// Replaces the images on a draft that is already in Shopify, one draft at a
// time. Staff see both sets first. Images added by hand are kept unless unticked.

import { useEffect, useState } from 'react'
import { ExternalLink, Loader } from 'lucide-react'
import ModalShell from '../ModalShell'
import {
  fetchDraftImages, fetchLookup, startLookup, updateDraftImages, type DraftImages,
} from '../../api/preorderImportApi'
import { orderedInteriors, stepProblems, type ImportRow } from './importRows'

const POLL_MS = 2000

interface Props {
  row: ImportRow
  productId: string
  adminUrl: string
  onDone: () => void
  onClose: () => void
}

/** Reads one title from Edelweiss, even though Shopify already has it. */
async function readEdelweiss(isbn: string, live: () => boolean) {
  let job = await startLookup([isbn], true)
  while (!job.done && live()) {
    await new Promise(r => window.setTimeout(r, POLL_MS))
    job = await fetchLookup(job.job_id)
  }
  const [row] = job.rows
  if (row.draft?.cover_image_url) return row.draft
  if (!live()) return null
  throw new Error(row.error ?? (row.draft ? 'Edelweiss has no cover for this title' : 'Edelweiss does not have this title'))
}

export default function DraftImagesModal({ row, productId, adminUrl, onDone, onClose }: Props) {
  const [now, setNow] = useState<DraftImages | null>(null)
  const [cover, setCover] = useState<string | null>(null)
  const [interiors, setInteriors] = useState<string[]>([])
  const [off, setOff] = useState<string[]>([])
  const [removing, setRemoving] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; problems: string[] } | null>(null)

  useEffect(() => {
    let live = true
    Promise.all([fetchDraftImages(productId), readEdelweiss(row.isbn13, () => live)])
      .then(([images, draft]) => {
        if (!live || !draft) return
        const fresh = draft.interior_image_urls
        // An order staff set in this import still applies.
        const order = orderedInteriors(row).filter(u => fresh.includes(u))
        setInteriors([...order, ...fresh.filter(u => !order.includes(u))])
        setOff(row.fields?.excludedImages ?? [])
        setCover(draft.cover_image_url)
        setNow(images)
        setRemoving(images.images.filter(i => i.from_importer).map(i => i.id))
      })
      .catch(e => { if (live) setError(e instanceof Error ? e.message : String(e)) })
    return () => { live = false }
    // The row is read once: this window works on what it showed when it opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productId, row.isbn13])

  const toggle = (list: string[], item: string) =>
    list.includes(item) ? list.filter(x => x !== item) : [...list, item]
  const chosen = interiors.filter(u => !off.includes(u))
  const byHand = now?.images.filter(i => !i.from_importer).length ?? 0
  const adding = chosen.length + 1

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const r = await updateDraftImages({
        product_id: productId, isbn13: row.isbn13, cover_image_url: cover!,
        interior_image_urls: chosen, remove_media_ids: removing,
      })
      setResult({ ok: r.ok, problems: stepProblems(r.steps) })
      if (r.ok) onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const picture = (key: string, url: string | null, alt: string, on: boolean, text: string, size: string, change?: () => void) => (
    <figure key={key} className="w-32">
      {url
        ? <img src={url} alt={alt} loading="lazy"
               className={`h-32 w-auto max-w-full object-contain rounded border dark:border-gray-700 ${on ? '' : 'opacity-40'}`} />
        : <div className="h-32 flex items-center justify-center rounded border dark:border-gray-700 text-xs text-gray-500">No preview</div>}
      <figcaption className="text-xs text-gray-600 dark:text-gray-400 mt-1">
        <label className="inline-flex items-center gap-1.5">
          <input type="checkbox" checked={on} disabled={!change || saving} onChange={change} /> {text}
        </label>
        {size && <div>{size}</div>}
        <div className="line-clamp-3" title={alt}>{alt || 'No alt text'}</div>
      </figcaption>
    </figure>
  )

  return (
    <ModalShell
      title="Update images" subtitle={now?.title ?? row.fields?.title ?? row.isbn13} size="xl"
      dismissible={!saving} onClose={onClose}
      footer={({ requestClose }) => (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-gray-600 dark:text-gray-400">
            {saving ? 'Shopify is loading the images. This can take a minute.'
              : now && !result && `Adds ${adding}, deletes ${removing.length}. Deleted images can't be restored.`}
          </span>
          <div className="flex gap-3">
            <button onClick={requestClose} disabled={saving}
                    className="px-4 py-2 rounded border dark:border-gray-700 text-sm disabled:opacity-40">
              {result ? 'Close' : 'Cancel'}
            </button>
            {!result && (
              <button onClick={() => void save()} disabled={!now || now.status !== 'DRAFT' || saving}
                      className="px-4 py-2 rounded bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium disabled:opacity-40">
                {saving ? 'Updating…' : 'Update this draft'}
              </button>
            )}
          </div>
        </div>
      )}
    >
      {error && <p role="alert" className="mb-4 text-sm text-red-600 dark:text-red-400">{error}</p>}
      {result ? (
        <div role="status" className="text-sm space-y-2">
          <p>{result.ok ? 'The images on this draft are updated.' : 'The images were not updated.'}</p>
          {result.problems.map(p => <p key={p} className="text-amber-600 dark:text-amber-400">{p}</p>)}
          <a href={adminUrl} target="_blank" rel="noopener noreferrer"
             className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline">
            Check it in Shopify <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      ) : !now ? !error && (
        <p role="status" className="inline-flex items-center gap-2 text-sm">
          <Loader className="w-4 h-4 animate-spin" /> Reading this title from Edelweiss. It takes about 16 seconds.
        </p>
      ) : now.status !== 'DRAFT' ? (
        <p className="text-sm">This product is no longer a draft, so its images can only be changed in Shopify.</p>
      ) : (
        <div className="space-y-6">
          <section>
            <h3 className="text-sm font-medium mb-2">On the draft now: tick what to keep</h3>
            {byHand > 0 && (
              <p className="text-sm text-amber-700 dark:text-amber-400 mb-2">
                {byHand === 1 ? '1 image was' : `${byHand} images were`} added by hand or given different alt text, so
                {byHand === 1 ? ' it is' : ' they are'} kept. Untick any that Edelweiss also has below, or the draft will show them twice.
              </p>
            )}
            <div className="flex flex-wrap gap-3">
              {now.images.map(i => picture(i.id, i.url, i.alt, !removing.includes(i.id), 'Keep',
                i.width && i.height ? `${i.width} × ${i.height}` : '', () => setRemoving(toggle(removing, i.id))))}
              {now.images.length === 0 && <p className="text-sm text-gray-500">No images.</p>}
            </div>
          </section>
          <section>
            <h3 className="text-sm font-medium mb-2">From Edelweiss: tick what to add</h3>
            <div className="flex flex-wrap gap-3">
              {picture('cover', cover, now.alt_text.cover, true, 'Cover', '')}
              {interiors.map((u, i) => picture(u, u, now.alt_text.interior, !off.includes(u), `Interior ${i + 1}`, '',
                () => setOff(toggle(off, u))))}
            </div>
            <p className="text-xs text-gray-500 mt-2">
              These go first, all 600 px tall. Any images you keep come after them.
            </p>
          </section>
        </div>
      )}
    </ModalShell>
  )
}
