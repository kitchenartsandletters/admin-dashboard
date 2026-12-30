// preorderImportApi.ts
// Bulk preorder import endpoints in edelweiss-service (its docs/preorder-import.md).

const EW_BASE = import.meta.env.VITE_EDELWEISS_SERVICE_URL as string
const EW_KEY  = import.meta.env.VITE_EDELWEISS_ADMIN_KEY as string

export interface ExistingProduct {
  product_id: string
  title: string
  status: string
  admin_url: string
}

/** Starting values from Edelweiss. Anything it didn't give is '' or null. */
export interface EdelweissDraft {
  isbn13: string
  title: string
  author: string
  sku: string
  /** The imprint, such as Atria Books. */
  publisher: string
  /** Who Edelweiss lists above it, such as Simon & Schuster. */
  parent_publisher?: string
  price: string
  weight_lbs: number | null
  binding: string
  pub_date: string
  description_html: string
  cover_image_url: string
  interior_image_urls: string[]
  other_contributors: string[]
}

export type LookupStatus = 'pending' | 'working' | 'found' | 'not_found' | 'exists' | 'cancelled' | 'error'

export interface LookupRow {
  isbn13: string
  status: LookupStatus
  draft: EdelweissDraft | null
  existing: ExistingProduct[]
  warnings: string[]
  error: string | null
}

export interface LookupJob {
  job_id: string
  done: boolean
  rows: LookupRow[]
}

export interface PreviewRequest {
  title: string
  author: string
  binding: string
  language_tag: string
  pub_date: string | null
  description_html: string
  signed: boolean
  season_tag: string | null
}

export interface Preview {
  body_html: string
  tags: string[]
  /** What an image gets unless staff change it. */
  alt_text?: { cover: string; interior: string }
}

export interface CreateRequest extends PreviewRequest {
  isbn13: string
  sku: string | null
  vendor: string
  price: string
  weight_lbs: number
  cover_image_url: string | null
  interior_image_urls: string[]
  /** Alt text staff wrote, by image URL. The service writes the rest. */
  image_alts: Record<string, string>
  collection_ids: string[]
}

export interface CreateStep {
  step: string
  ok: boolean
  blocking: boolean
  errors?: Array<{ message: string }> | null
}

export interface CreateResult {
  isbn13: string
  ok: boolean
  product_id: string | null
  /** Missing if edelweiss-service is older than this. */
  inventory_item_id?: string | null
  admin_url: string | null
  steps: CreateStep[]
}

export interface WeightSuggestion {
  /** Shipping weight, with the packaging pound already added. */
  weight_lbs: number
  /** Null when only the imprint's usual weight was available. */
  size: string | null
  compared_with: string
  count: number
}
/** `unread`: titles whose size hasn't been read. Looking them up again reads it. */
export interface Weights { suggestions: Record<string, WeightSuggestion>; unread: string[] }

export interface DraftImages {
  product_id: string
  title: string
  status: string
  images: Array<{
    id: string; alt: string; url: string | null; width: number | null; height: number | null
    /** False when a person added the image or reworded its alt text. */
    from_importer: boolean
  }>
  alt_text: { cover: string; interior: string }
}

export interface UpdateImagesRequest {
  product_id: string
  isbn13: string
  cover_image_url: string
  interior_image_urls: string[]
  remove_media_ids: string[]
}

export interface Collection { id: string; title: string }

export class ImportApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Set on a 409: the products that already carry the ISBN. */
    readonly existing: ExistingProduct[] = [],
  ) {
    super(message)
    this.name = 'ImportApiError'
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${EW_BASE}/preorders/import${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', 'x-admin-key': EW_KEY },
  })
  if (res.ok) return res.json()

  const body = await res.json().catch(() => null)
  const detail = body?.detail
  if (Array.isArray(detail)) {
    // Validation errors: name the field, which is the last part of `loc`.
    throw new ImportApiError(res.status, detail.map((d: any) => `${d.loc?.at(-1)}: ${d.msg}`).join('; '))
  }
  throw new ImportApiError(
    res.status,
    typeof detail === 'string' ? detail : detail?.message ?? `Server error ${res.status}`,
    detail?.existing ?? [],
  )
}

const post = <T,>(path: string, body: unknown) =>
  call<T>(path, { method: 'POST', body: JSON.stringify(body) })

/** `readExisting` reads Edelweiss even for titles already in Shopify. */
export const startLookup   = (isbns: string[], readExisting = false) =>
  post<LookupJob>('/lookup', { isbns, read_existing: readExisting })
export const fetchLookup   = (jobId: string) => call<LookupJob>(`/lookup/${jobId}`)
export const cancelLookup  = (jobId: string) => call<{ ok: boolean }>(`/lookup/${jobId}`, { method: 'DELETE' })
export const previewRow    = (body: PreviewRequest) => post<Preview>('/preview', body)
export const createRow     = (body: CreateRequest) => post<CreateResult>('/create', body)
/** Reads one title from Edelweiss again. Takes about 16 seconds. */
export async function fetchPublisher(isbn: string): Promise<{ publisher: string; parentPublisher: string }> {
  const res = await fetch(`${EW_BASE}/lookup/${isbn}/fresh`, { headers: { 'x-admin-key': EW_KEY } })
  const body = await res.json().catch(() => null)
  if (!res.ok) throw new ImportApiError(res.status, body?.detail ?? `Server error ${res.status}`)
  return { publisher: body.record.publisher ?? '', parentPublisher: body.record.parent_publisher ?? '' }
}
export const fetchWeights  = (isbns: string[]) => post<Weights>('/weights', { isbns })
export const fetchDraftImages = (productId: string) => call<DraftImages>(`/images/${productId.split('/').pop()}`)
export const updateDraftImages = (body: UpdateImagesRequest) =>
  post<{ ok: boolean; steps: CreateStep[] }>('/images', body)
export const fetchCollections = () =>
  call<{ collections: Collection[] }>('/collections').then(r => r.collections)
