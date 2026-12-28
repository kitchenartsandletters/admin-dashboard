// ImportRowModal.tsx
// Everything about one title that doesn't fit in the table: the images, the
// description, collections, and a preview of the finished Shopify body.

import { useEffect, useMemo, useState } from 'react'
import ModalShell from '../ModalShell'
import { previewRow, type Collection } from '../../api/preorderImportApi'
import {
  LANGUAGES, previewPayload, type ImportRow, type RowFields,
} from './importRows'

const PREVIEW_DELAY_MS = 500

const label = 'block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1'
const input = `w-full px-3 py-2 border rounded text-sm bg-white dark:bg-gray-800 dark:border-gray-600
  dark:text-white focus:ring-2 focus:ring-blue-500/20 outline-none`

function previewDocument(body: string): string {
  return `<!doctype html><base target="_blank"><style>
    body{font:14px/1.55 system-ui,sans-serif;color:#111;margin:16px}p{margin:0 0 1em}</style>${body}`
}

interface Props {
  row: ImportRow
  seasonTag: string
  includeInteriors: boolean
  collections: Collection[]
  collectionsError: string | null
  onChange: (patch: Partial<RowFields>) => void
  onClose: () => void
}

export default function ImportRowModal({
  row, seasonTag, includeInteriors, collections, collectionsError, onChange, onClose,
}: Props) {
  const f = row.fields!
  const [preview, setPreview] = useState<{ body_html: string; tags: string[] } | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [zoomed, setZoomed] = useState<string | null>(null)
  const [filter, setFilter] = useState('')

  // The service builds the preview with the same code that writes to Shopify.
  const payload = JSON.stringify(previewPayload(f, seasonTag))
  useEffect(() => {
    let live = true
    const timer = window.setTimeout(() => {
      previewRow(JSON.parse(payload))
        .then(p => { if (live) { setPreview(p); setPreviewError(null) } })
        .catch(e => { if (live) setPreviewError(e instanceof Error ? e.message : String(e)) })
    }, PREVIEW_DELAY_MS)
    return () => { live = false; window.clearTimeout(timer) }
  }, [payload])

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return collections.filter(c => f.collectionIds.includes(c.id) || !q || c.title.toLowerCase().includes(q))
  }, [collections, filter, f.collectionIds])

  const toggle = (list: string[], item: string) =>
    list.includes(item) ? list.filter(x => x !== item) : [...list, item]

  return (
    <ModalShell
      title={f.title || row.isbn13}
      subtitle={[row.isbn13, row.publisher].filter(Boolean).join(' · ')}
      size="xl"
      onClose={onClose}
      footer={({ requestClose }) => (
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-gray-500 dark:text-gray-400">Changes are kept as you type.</span>
          <button onClick={requestClose}
                  className="px-4 py-2 rounded bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium">
            Done
          </button>
        </div>
      )}
    >
      <div className="space-y-6">
        <section>
          <h3 className={label}>Images</h3>
          <div className="flex flex-wrap gap-3">
            {row.coverUrl && (
              <figure>
                <button type="button" onClick={() => setZoomed(row.coverUrl)} aria-label="Enlarge cover">
                  <img src={row.coverUrl} alt="Cover" className="h-44 w-auto rounded border dark:border-gray-700" />
                </button>
                <figcaption className="text-xs text-gray-500 mt-1">Cover</figcaption>
              </figure>
            )}
            {row.interiorUrls.map((url, i) => {
              const on = includeInteriors && !f.excludedImages.includes(url)
              return (
                <figure key={url}>
                  <button type="button" onClick={() => setZoomed(url)} aria-label={`Enlarge interior ${i + 1}`}>
                    <img src={url} alt={`Interior ${i + 1}`} loading="lazy"
                         className={`h-44 w-auto rounded border dark:border-gray-700 ${on ? '' : 'opacity-40'}`} />
                  </button>
                  <figcaption className="text-xs text-gray-500 mt-1">
                    <label className="inline-flex items-center gap-1.5">
                      <input type="checkbox" checked={on} disabled={!includeInteriors}
                             onChange={() => onChange({ excludedImages: toggle(f.excludedImages, url) })} />
                      Interior {i + 1}
                    </label>
                  </figcaption>
                </figure>
              )
            })}
          </div>
          {row.interiorUrls.length === 0 && (
            <p className="text-xs text-gray-500 mt-2">Edelweiss has no interior images for this title.</p>
          )}
          {row.interiorUrls.length > 0 && !includeInteriors && (
            <p className="text-xs text-gray-500 mt-2">
              Interior images are off for this import. Turn them on above the table to add them.
            </p>
          )}
        </section>

        <section className="grid gap-5 lg:grid-cols-2">
          <div>
            <label className={label} htmlFor="import-description">Publisher description (HTML)</label>
            <textarea id="import-description" value={f.description} rows={16} spellCheck
                      onChange={e => onChange({ description: e.target.value })}
                      className={`${input} font-mono text-xs leading-relaxed`} />
            <p className="text-xs text-gray-500 mt-1">
              The preorder lines, binding and rewards footer are added for you.
            </p>
          </div>
          <div>
            <h3 className={label}>How it will look in Shopify</h3>
            {/* sandbox="" blocks scripts: the HTML comes from a third-party site. */}
            <iframe title="Product description preview" sandbox="" srcDoc={previewDocument(preview?.body_html ?? '')}
                    className="w-full h-80 rounded border bg-white dark:border-gray-700" />
            {previewError && <p className="text-xs text-red-600 mt-1">Preview failed: {previewError}</p>}
            <div className="flex flex-wrap gap-1.5 mt-2">
              {preview?.tags.map(t => (
                <span key={t} className="px-2 py-0.5 rounded bg-gray-100 dark:bg-gray-800 text-xs">{t}</span>
              ))}
            </div>
          </div>
        </section>

        <section className="grid gap-5 lg:grid-cols-2">
          <div className="space-y-4">
            <div>
              <label className={label} htmlFor="import-sku">SKU</label>
              <input id="import-sku" value={f.sku} placeholder="Same as author"
                     onChange={e => onChange({ sku: e.target.value })} className={input} />
            </div>
            <div>
              <label className={label} htmlFor="import-language">Language</label>
              <select id="import-language" value={f.language}
                      onChange={e => onChange({ language: e.target.value })} className={input}>
                {LANGUAGES.map(l => <option key={l.tag} value={l.tag}>{l.label}</option>)}
              </select>
            </div>
            {row.otherContributors.length > 0 && (
              <p className="text-xs text-gray-500">
                Also credited on Edelweiss, not added: {row.otherContributors.join(', ')}
              </p>
            )}
          </div>
          <div>
            <label className={label} htmlFor="import-collections">Collections</label>
            <input id="import-collections" value={filter} onChange={e => setFilter(e.target.value)}
                   placeholder="Filter collections" className={input} />
            <div className="mt-2 max-h-48 overflow-y-auto border rounded dark:border-gray-700 divide-y dark:divide-gray-800">
              <p className="px-3 py-1.5 text-sm text-gray-500">Preorder (always added)</p>
              {shown.map(c => (
                <label key={c.id} className="flex items-center gap-2 px-3 py-1.5 text-sm cursor-pointer">
                  <input type="checkbox" checked={f.collectionIds.includes(c.id)}
                         onChange={() => onChange({ collectionIds: toggle(f.collectionIds, c.id) })} />
                  {c.title}
                </label>
              ))}
            </div>
            {collectionsError && (
              <p className="text-xs text-red-600 mt-1">Collections didn't load: {collectionsError}</p>
            )}
          </div>
        </section>
      </div>

      {zoomed && (
        <ModalShell title="Image" size="lg" closeOnBackdrop onClose={() => setZoomed(null)}>
          <img src={zoomed} alt="" className="mx-auto max-w-full h-auto" />
        </ModalShell>
      )}
    </ModalShell>
  )
}
