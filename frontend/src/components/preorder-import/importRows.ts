// importRows.ts
// Row model and pure logic for the bulk preorder import: reading ISBNs out of a
// CSV, merging lookup results without touching staff edits, and deciding
// whether a row is ready to write.

import Papa from 'papaparse'
import type {
  CreateRequest, CreateStep, ExistingProduct, LookupRow, LookupStatus,
} from '../../api/preorderImportApi'

export const BINDINGS = ['Hardcover', 'Paperback', 'Flexibound', 'Spiral Bound', 'Board Book']

export const LANGUAGES = [
  { tag: 'Ln_En', label: 'English' },
  { tag: 'Ln_Es', label: 'Spanish' },
  { tag: 'Ln_Fr', label: 'French' },
  { tag: 'Ln_De', label: 'German' },
  { tag: 'Ln_It', label: 'Italian' },
  { tag: 'Ln_Pt', label: 'Portuguese' },
]

/** What staff can edit. */
export interface RowFields {
  title: string
  author: string
  /** Blank means "same as author"; the service fills it in. */
  sku: string
  /** The supplier profile's exact name, never an old vendor code. */
  vendor: string
  price: string
  weight: string
  binding: string
  language: string
  pubDate: string
  description: string
  signed: boolean
  collectionIds: string[]
  /** Interior images staff switched off for this title. */
  excludedImages: string[]
  /** Interior images in the order staff dragged them. Missing until they do. */
  imageOrder?: string[]
  /** Alt text staff changed, by image URL. Missing on older saved rows. */
  altText?: Record<string, string>
}

export interface CreatedDraft {
  adminUrl: string | null
  problems: string[]
  /** Missing on drafts made before imprints were saved. */
  inventoryItemId?: string | null
  imprintSaved?: boolean
  imprintError?: string | null
}

export interface ImportRow {
  isbn13: string
  status: LookupStatus
  error: string | null
  warnings: string[]
  existing: ExistingProduct[]
  /** Null until Edelweiss has answered. */
  fields: RowFields | null
  publisher: string
  /** Missing on rows looked up before Edelweiss's parent publisher was read. */
  parentPublisher?: string
  coverUrl: string
  interiorUrls: string[]
  /** False or missing on rows looked up when only five images were read. */
  allImages?: boolean
  /** When Edelweiss last said whether the title is cancelled. Missing on older rows. */
  checkedAt?: number
  /** Only for cancelled titles that never got fields. */
  title?: string
  otherContributors: string[]
  selected: boolean
  /** How sure the vendor suggestion is; null once staff have set it. */
  vendorGuess: 'likely' | 'unsure' | null
  created: CreatedDraft | null
  createError: string | null
}

// ── CSV ──────────────────────────────────────────────────────────────────────

function isIsbn13(s: string): boolean {
  if (!/^97[89]\d{10}$/.test(s)) return false
  return [...s].reduce((sum, d, i) => sum + Number(d) * (i % 2 ? 3 : 1), 0) % 10 === 0
}

function isbn10To13(s: string): string | null {
  if (!/^\d{9}[\dX]$/i.test(s)) return null
  const sum = [...s.toUpperCase()].reduce((t, c, i) => t + (c === 'X' ? 10 : Number(c)) * (10 - i), 0)
  if (sum % 11 !== 0) return null
  const base = `978${s.slice(0, 9)}`
  const check = [...base].reduce((t, d, i) => t + Number(d) * (i % 2 ? 3 : 1), 0)
  return base + ((10 - (check % 10)) % 10)
}

export interface ParsedIsbns {
  isbns: string[]
  duplicates: number
  /** Lines with something in them but no usable ISBN. */
  problems: Array<{ line: number; text: string; reason: string }>
}

/** Reads one ISBN per line from any column, so a bare list and a full sheet both work. */
export function parseIsbns(text: string): ParsedIsbns {
  const lines = Papa.parse<string[]>(text.replace(/^\uFEFF/, ''), { skipEmptyLines: false }).data
  const isbns: string[] = []
  const problems: ParsedIsbns['problems'] = []
  let duplicates = 0

  lines.forEach((cells, i) => {
    const filled = cells.map(c => c.trim()).filter(Boolean)
    if (!filled.length) return
    const codes = filled.map(c => c.replace(/^'/, '').replace(/[\s-]/g, ''))
    const isbn = codes.find(isIsbn13) ?? codes.map(isbn10To13).find(c => c != null)
    if (isbn) {
      if (isbns.includes(isbn)) duplicates++
      else isbns.push(isbn)
      return
    }
    // The first line of text with no digits in it is a header.
    if (i === 0 && !/\d/.test(filled.join(''))) return
    const reason = codes.some(c => /^\d(\.\d+)?E\+?\d+$/i.test(c))
      ? 'Excel shortened this number. Format the column as text and export again.'
      : codes.some(c => /^97[89]\d{10}$/.test(c))
        ? 'The check digit is wrong, so there is probably a typo.'
        : 'No ISBN found on this line.'
    problems.push({ line: i + 1, text: filled.join(', ').slice(0, 60), reason })
  })
  return { isbns, duplicates, problems }
}

// ── Rows ─────────────────────────────────────────────────────────────────────

export function newRow(isbn13: string): ImportRow {
  return {
    isbn13, status: 'pending', error: null, warnings: [], existing: [], fields: null,
    publisher: '', coverUrl: '', interiorUrls: [], otherContributors: [],
    selected: false, vendorGuess: null, created: null, createError: null,
  }
}

/** Apply lookup progress. A row that already has fields is never overwritten. */
export function mergeLookup(rows: ImportRow[], results: LookupRow[]): ImportRow[] {
  const byIsbn = new Map(results.map(r => [r.isbn13, r]))
  return rows.map(row => {
    const r = byIsbn.get(row.isbn13)
    if (!r || row.created) return row
    // Someone made this title elsewhere since it was looked up.
    if (r.status === 'exists') return { ...row, status: 'exists', existing: r.existing, selected: false }
    // A finished lookup says whether the publisher has cancelled the title.
    const settled = r.status === 'found' || r.status === 'cancelled'
    const status = settled && {
      status: r.status, checkedAt: Date.now(),
      ...(r.status === 'cancelled' && { selected: false }),
    }
    if (row.fields) {
      // Only the status, the publisher and extra images are taken, so staff edits are safe.
      const d = r.draft
      if (!d) return row
      const more = d.interior_image_urls.filter(u => !row.interiorUrls.includes(u))
      const order = row.fields.imageOrder
      return {
        ...row,
        ...status,
        ...(row.parentPublisher == null && d.parent_publisher != null
          && { publisher: d.publisher || row.publisher, parentPublisher: d.parent_publisher }),
        allImages: true,
        interiorUrls: [...row.interiorUrls, ...more],
        fields: order ? { ...row.fields, imageOrder: [...order, ...more] } : row.fields,
      }
    }
    const next: ImportRow = {
      ...row, status: r.status, error: r.error, warnings: r.warnings, existing: r.existing,
    }
    if (r.status === 'cancelled') return { ...next, ...status, title: r.draft?.title, coverUrl: r.draft?.cover_image_url ?? '' }
    if (r.status !== 'found' || !r.draft) return next
    const d = r.draft
    return {
      ...next,
      ...status,
      selected: true,
      publisher: d.publisher,
      parentPublisher: d.parent_publisher,
      coverUrl: d.cover_image_url,
      interiorUrls: d.interior_image_urls,
      allImages: true,
      otherContributors: d.other_contributors,
      fields: {
        title: d.title, author: d.author, sku: '', vendor: '', price: d.price,
        weight: d.weight_lbs == null ? '' : String(d.weight_lbs),
        binding: d.binding, language: 'Ln_En', pubDate: d.pub_date,
        description: d.description_html, signed: false, collectionIds: [], excludedImages: [],
      },
    }
  })
}

const CHECK_AGAIN_MS = 24 * 60 * 60 * 1000

/** Publishers cancel titles at any time, so an old answer isn't enough to create a draft on. */
export function needsStatusCheck(row: ImportRow, now: number): boolean {
  return (isEditable(row) || row.status === 'cancelled') && now - (row.checkedAt ?? 0) > CHECK_AGAIN_MS
}

/** The importer once stopped at five images, so a title with five may have more. */
export function mayHaveMoreImages(row: ImportRow): boolean {
  return !row.allImages && row.interiorUrls.length >= 5
}

/** Interior images in store order, switched-off ones included. */
export function orderedInteriors(row: ImportRow): string[] {
  return row.fields?.imageOrder ?? row.interiorUrls
}

export function chosenInteriors(row: ImportRow, includeInteriors: boolean): string[] {
  if (!includeInteriors || !row.fields) return []
  const off = row.fields.excludedImages
  return orderedInteriors(row).filter(u => !off.includes(u))
}

export type FieldKey = 'title' | 'author' | 'vendor' | 'price' | 'weight' | 'binding' | 'pubDate'

/** Fields that must be fixed before the row can be written. */
export function missingFields(f: RowFields, supplierNames: Set<string>): FieldKey[] {
  const out: FieldKey[] = []
  if (!f.title.trim()) out.push('title')
  if (!f.author.trim()) out.push('author')
  if (!supplierNames.has(f.vendor)) out.push('vendor')
  if (!/^\d+(\.\d{1,2})?$/.test(f.price.trim()) || Number(f.price) <= 0) out.push('price')
  if (!(Number(f.weight) > 0)) out.push('weight')
  if (!f.binding) out.push('binding')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.pubDate)) out.push('pubDate')
  return out
}

export const FIELD_LABEL: Record<FieldKey, string> = {
  title: 'title', author: 'author', vendor: 'supplier', price: 'price',
  weight: 'weight', binding: 'binding', pubDate: 'pub date',
}

/** Problems worth a look that don't block writing. */
export function cautions(row: ImportRow, today: string): string[] {
  const f = row.fields
  if (!f) return []
  const out = [...row.warnings]
  if (f.pubDate && f.pubDate <= today) out.push('Pub date is not in the future')
  if (!f.description.trim()) out.push('No description')
  if (!row.coverUrl) out.push('No cover image')
  return out
}

export function isEditable(row: ImportRow): boolean {
  return !!row.fields && !row.created && row.status === 'found'
}

/** Winter/spring lists are tagged ws-YEAR-preorder. Other seasons are typed in. */
export function guessSeasonTag(rows: ImportRow[]): string {
  const dates = rows.map(r => r.fields?.pubDate).filter((d): d is string => !!d)
  const years = new Map<string, number>()
  for (const d of dates) {
    if (Number(d.slice(5, 7)) <= 6) years.set(d.slice(0, 4), (years.get(d.slice(0, 4)) ?? 0) + 1)
  }
  const [year, count] = [...years].sort((a, b) => b[1] - a[1])[0] ?? ['', 0]
  return count > dates.length / 2 ? `ws-${year}-preorder` : ''
}

export function previewPayload(f: RowFields, seasonTag: string) {
  return {
    title: f.title, author: f.author, binding: f.binding, language_tag: f.language,
    pub_date: f.pubDate || null, description_html: f.description, signed: f.signed,
    season_tag: seasonTag.trim() || null,
  }
}

export function createPayload(row: ImportRow, seasonTag: string, includeInteriors: boolean): CreateRequest {
  const f = row.fields!
  const interiors = chosenInteriors(row, includeInteriors)
  return {
    ...previewPayload(f, seasonTag),
    isbn13: row.isbn13,
    sku: f.sku.trim() || null,
    vendor: f.vendor,
    price: f.price.trim(),
    weight_lbs: Number(f.weight),
    cover_image_url: row.coverUrl || null,
    interior_image_urls: interiors,
    image_alts: Object.fromEntries(
      [row.coverUrl, ...interiors].filter(u => f.altText?.[u]?.trim()).map(u => [u, f.altText![u].trim()])),
    collection_ids: f.collectionIds,
  }
}

const STEP_PROBLEM: Record<string, string> = {
  inventoryItemUpdate: 'Weight not set',
  inventoryActivate: 'Not stocked at Kitchen Arts & Letters',
  productCreateMedia: 'Images not attached',
  imagesReady: 'New images not loaded, so the old ones were kept',
  undoNewImages: 'Some new images may still be on the draft',
  productReorderMedia: 'Images not put in order',
  productDeleteMedia: 'Old images not deleted',
}

/** The Shopify draft for a row, made here or found by its ISBN. */
export function draftOf(row: ImportRow): { productId: string; adminUrl: string } | null {
  const url = row.created?.adminUrl
  if (url) return { productId: `gid://shopify/Product/${url.split('/').pop()}`, adminUrl: url }
  const [p, another] = row.existing
  return !row.created && p?.status === 'DRAFT' && !another ? { productId: p.product_id, adminUrl: p.admin_url } : null
}

/** A draft whose imprint supply-chain-service doesn't have yet. */
export function needsImprint(row: ImportRow): boolean {
  // No publisher and a known parent field means Edelweiss was asked and has none.
  return !!row.created && !row.created.imprintSaved && (!!row.publisher || row.parentPublisher == null)
}

/** Plain-language list of what didn't work on a product that was created. */
export function stepProblems(steps: CreateStep[]): string[] {
  return steps.filter(s => !s.ok).map(s => {
    const why = s.errors?.map(e => e.message).join('; ')
    return `${STEP_PROBLEM[s.step] ?? s.step}${why ? `: ${why}` : ''}`
  })
}
