// ImportRowModal.tsx
// Everything about one title that doesn't fit in the table: the images, the
// description, collections, and a preview of the finished Shopify body.

import { useEffect, useState } from 'react'
import ModalShell from '../ModalShell'
import { previewRow, type Collection, type Preview } from '../../api/preorderImportApi'
import CollectionPicker from './CollectionPicker'
import {
  BINDINGS, LANGUAGES, orderedInteriors, previewPayload, type ImportRow, type RowFields,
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
  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [zoomed, setZoomed] = useState<string | null>(null)

  const interiors = orderedInteriors(row)
  const [dragged, setDragged] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const move = (url: string, to: number) => {
    const order = interiors.filter(u => u !== url)
    order.splice(to, 0, url)
    onChange({ imageOrder: order })
  }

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

  const toggle = (list: string[], item: string) =>
    list.includes(item) ? list.filter(x => x !== item) : [...list, item]

  const altField = (url: string, name: string, standard = '') => (
    <textarea aria-label={`Alt text for ${name}`} rows={3} maxLength={512} placeholder={standard || 'Alt text'}
              value={f.altText?.[url] ?? standard}
              onChange={e => onChange({ altText: { ...f.altText, [url]: e.target.value } })}
              className={`${input} !px-2 !py-1 !text-xs mt-1 resize-y`} />
  )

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
              <figure className="w-44">
                <button type="button" onClick={() => setZoomed(row.coverUrl)} aria-label="Enlarge cover">
                  <img src={row.coverUrl} alt="Cover" className="h-44 w-auto max-w-full object-contain rounded border dark:border-gray-700" />
                </button>
                <figcaption className="text-xs text-gray-500 mt-1">Cover</figcaption>
                {altField(row.coverUrl, 'cover', preview?.alt_text?.cover)}
              </figure>
            )}
            {interiors.map((url, i) => {
              const on = includeInteriors && !f.excludedImages.includes(url)
              return (
                <figure key={url}
                        onDragOver={e => { if (dragged) { e.preventDefault(); setDropAt(i) } }}
                        onDrop={e => { if (dragged) { e.preventDefault(); move(dragged, i) } }}
                        className={`w-44 rounded ${dragged && dragged !== url && dropAt === i ? 'ring-2 ring-blue-500 ring-offset-4 dark:ring-offset-gray-900' : ''}`}>
                  <button type="button" onClick={() => setZoomed(url)} aria-label={`Enlarge interior ${i + 1}`}>
                    <img src={url} alt={`Interior ${i + 1}`} loading="lazy"
                         onDragStart={e => { e.dataTransfer.effectAllowed = 'move'; setDragged(url) }}
                         onDragEnd={() => { setDragged(null); setDropAt(null) }}
                         className={`${interiors.length > 1 ? 'cursor-grab' : ''} h-44 w-auto max-w-full object-contain rounded border dark:border-gray-700 ${on ? '' : 'opacity-40'}`} />
                  </button>
                  <figcaption className="flex items-center justify-between text-xs text-gray-500 mt-1">
                    <label className="inline-flex items-center gap-1.5">
                      <input type="checkbox" checked={on} disabled={!includeInteriors}
                             onChange={() => onChange({ excludedImages: toggle(f.excludedImages, url) })} />
                      Interior {i + 1}
                    </label>
                    {interiors.length > 1 && (
                      <span>
                        <button type="button" disabled={i === 0} onClick={() => move(url, i - 1)}
                                aria-label={`Move interior ${i + 1} earlier`} className="px-1.5 disabled:opacity-30">←</button>
                        <button type="button" disabled={i === interiors.length - 1} onClick={() => move(url, i + 1)}
                                aria-label={`Move interior ${i + 1} later`} className="px-1.5 disabled:opacity-30">→</button>
                      </span>
                    )}
                  </figcaption>
                  {on && altField(url, `interior ${i + 1}`, preview?.alt_text?.interior)}
                </figure>
              )
            })}
          </div>
          {interiors.length > 1 && (
            <p className="text-xs text-gray-500 mt-2">
              Drag the interior images, or use the arrows, to set their order in the store. The cover always comes first.
            </p>
          )}
          {row.coverUrl && (
            <p className="text-xs text-gray-500 mt-2">
              The text under each image is its alt text, read aloud by screen readers. Clear it to go back to the standard wording.
            </p>
          )}
          {row.interiorUrls.length === 0 && (
            <p className="text-xs text-gray-500 mt-2">Edelweiss has no interior images for this title.</p>
          )}
          {row.interiorUrls.length > 0 && !includeInteriors && (
            <p className="text-xs text-gray-500 mt-2">
              Interior images are off for this import. Turn them on above the table to add them.
            </p>
          )}
        </section>

        <section>
          <h3 className={label}>Product metafields</h3>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label className={label} htmlFor="import-author">Author</label>
              <input id="import-author" value={f.author}
                     onChange={e => onChange({ author: e.target.value })} className={input} />
            </div>
            <div>
              <label className={label} htmlFor="import-binding">Binding</label>
              <select id="import-binding" value={f.binding}
                      onChange={e => onChange({ binding: e.target.value })} className={input}>
                <option value="">Choose</option>
                {BINDINGS.map(b => <option key={b}>{b}</option>)}
              </select>
            </div>
            <div>
              <label className={label} htmlFor="import-language">Language</label>
              <select id="import-language" value={f.language}
                      onChange={e => onChange({ language: e.target.value })} className={input}>
                {LANGUAGES.map(l => <option key={l.tag} value={l.tag}>{l.label}</option>)}
              </select>
            </div>
            <div>
              <label className={label} htmlFor="import-pub-date">Publication Date</label>
              <input id="import-pub-date" type="date" value={f.pubDate}
                     onChange={e => onChange({ pubDate: e.target.value })} className={input} />
            </div>
          </div>
          <p className="text-xs text-gray-500 mt-1">
            Same values as in the table. They also set the date line, the binding line and the tags.
          </p>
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
            {row.otherContributors.length > 0 && (
              <p className="text-xs text-gray-500">
                Also credited on Edelweiss, not added: {row.otherContributors.join(', ')}
              </p>
            )}
          </div>
          <div>
            <h3 className={label}>Collections</h3>
            <CollectionPicker collections={collections} error={collectionsError} picked={[f.collectionIds]}
                              onToggle={id => onChange({ collectionIds: toggle(f.collectionIds, id) })} />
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
