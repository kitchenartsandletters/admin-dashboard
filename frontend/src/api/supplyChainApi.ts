// supplyChainApi.ts
// All HTTP calls to the supply-chain-service backend.

import type {
  SupplierParty, SupplierPartyCreate,
  SupplierAccount, SupplierAccountCreate, SupplierAccountUpdate, SupplierPartyUpdate, SupplierContactUpdate,
  SupplierContact, SupplierContactCreate,
  SupplierProduct, SupplierDetail,
} from '../supply-chain/suppliers/supplierTypes'
import type {
  PurchaseOrder, PurchaseOrderDetail, PurchaseOrderLine,
} from '../supply-chain/purchase-orders/purchaseOrderTypes'
import type {
  ReceiveRequest, ReceiveResult, Receipt, DamageResolution,
} from '../supply-chain/receiving/receivingTypes'
import type {
  InventoryTransfer, TransferDetail, TransferResult,
} from '../supply-chain/transfers/transferTypes'
import type {
  B2bCustomer, B2bCustomerCreate,
} from '../supply-chain/b2b-customers/b2bCustomerTypes'
import { poPdfFilename } from '../supply-chain/purchase-orders/poNumber'

const SC_BASE_URL = import.meta.env.VITE_SC_BASE_URL as string
const SC_TOKEN    = import.meta.env.VITE_SC_ADMIN_TOKEN as string
if (!SC_BASE_URL) console.error('[supplyChainApi] VITE_SC_BASE_URL is not set')
const headers = { 'Content-Type': 'application/json', 'X-Admin-Token': SC_TOKEN }

// ---------------------------------------------------------------------------
// Actor attribution
//
// X-Admin-Token is a single shared service token, so the backend cannot
// authenticate who made a request. The dashboard does know: AuthProvider holds
// a Supabase session with an email and a role. We forward those so writes can
// be attributed in purchase_order_line_changes.
//
// The backend stores these as asserted_actor_email / asserted_actor_role and
// marks both CLIENT-ASSERTED, NOT AUTHENTICATED. Treat them the same way here:
// they are a useful record of who was signed in, not proof of identity.
//
// Both headers are optional. Until setScActor is called they are simply absent
// and the backend records the write as unattributed, exactly as before. The
// change log's `source` column reads api:update_po_line either way, so the
// boundary between unattributed and attributed writes stays visible.
//
// Staff on shared terminals (migration 064, PO_LINE_AUDIT.md §1). On a role
// 'user' session such as letters@ the email names the shared login, not the
// person at the keyboard; that person is the StaffProvider's PIN-picked
// staff member. X-Actor-Staff-Id / X-Actor-Staff-Name carry them, stored as
// asserted_staff_id / asserted_staff_name. The email and role headers keep
// meaning "the Supabase session" and are never overloaded with the staff name.
//
//   - The name is sent encodeURIComponent'd. Header values must be Latin-1, so
//     fetch() throws outright on a name like "Zoë"; the server decodes it.
//   - The id is sent only when it looks like a UUID. The backend 422s a
//     malformed one, and the id comes from localStorage, so a stale or odd
//     value there must cost the attribution, never the edit. The name is still
//     sent on its own.
// ---------------------------------------------------------------------------
interface ScActor {
  email?: string | null
  role?: string | null
  staffId?: string | null
  staffName?: string | null
}

let _actor: ScActor = {}

export function setScActor(actor: ScActor | null): void {
  _actor = actor ?? {}
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function actorHeaders(): Record<string, string> {
  const h: Record<string, string> = {}
  if (_actor.email) h['X-Actor-Email'] = _actor.email
  if (_actor.role)  h['X-Actor-Role']  = _actor.role
  const staffId   = _actor.staffId?.trim()
  const staffName = _actor.staffName?.trim()
  if (staffId && UUID_RE.test(staffId)) h['X-Actor-Staff-Id'] = staffId
  if (staffName) h['X-Actor-Staff-Name'] = encodeURIComponent(staffName)
  return h
}

// ---------------------------------------------------------------------------
// Errors
//
// FastAPI's `detail` is not always a string. It can be:
//   - a string                      most routes
//   - an object                     the PO line floor guard's 409, which carries
//                                   { message, minimum_quantity_ordered }
//   - an array of {loc, msg, type}  request validation errors
//
// The previous code interpolated `detail` straight into a template literal, so
// anything but a string surfaced to staff as "[409] [object Object]". The floor
// guard went live on 2026-11-02, which made that reachable from the PO detail
// sidebar whenever someone lowers an ordered quantity too far.
//
// ScApiError keeps the readable message in `message` and preserves the parsed
// body, so callers can read structured fields — e.g. minimum_quantity_ordered —
// to build a better message than the generic one.
// ---------------------------------------------------------------------------
export class ScApiError extends Error {
  readonly status: number
  /** Raw `detail` as returned: string, object, array, or null. */
  readonly detail: unknown
  /** `detail` when it is a plain object, else null. Where structured fields live. */
  readonly data: Record<string, unknown> | null
  /** The readable message without the "[409] " prefix. What staff should see. */
  readonly text: string

  constructor(status: number, message: string, detail: unknown, data: Record<string, unknown> | null) {
    super(`[${status}] ${message}`)
    this.name = 'ScApiError'
    this.status = status
    this.detail = detail
    this.data = data
    this.text = message
    // Keep instanceof working when the bundle targets ES5.
    Object.setPrototypeOf(this, ScApiError.prototype)
  }
}

/** Pull a human-readable string out of whatever shape `detail` arrived in. */
function detailMessage(detail: unknown, fallback: string): string {
  if (typeof detail === 'string' && detail.trim()) return detail.trim()

  // Request validation errors: [{loc, msg, type}, …]
  if (Array.isArray(detail)) {
    const msgs = detail
      .map(d => (d && typeof d === 'object' && 'msg' in d ? String((d as { msg: unknown }).msg) : null))
      .filter((m): m is string => !!m && m.trim().length > 0)
    if (msgs.length) return msgs.join('; ')
  }

  if (detail && typeof detail === 'object') {
    const obj = detail as Record<string, unknown>
    for (const key of ['message', 'detail', 'error']) {
      const v = obj[key]
      if (typeof v === 'string' && v.trim()) return v.trim()
    }
  }

  return fallback
}

/** Build an ScApiError from a failed Response, reading the body at most once. */
async function scError(res: Response, fallback?: string): Promise<ScApiError> {
  let body: unknown = null
  try { body = await res.json() } catch { /* empty or non-JSON body */ }

  const envelope = body && typeof body === 'object' ? (body as Record<string, unknown>) : null
  const detail = envelope ? (envelope.detail ?? envelope.message ?? null) : null
  const data = detail && typeof detail === 'object' && !Array.isArray(detail)
    ? (detail as Record<string, unknown>)
    : null

  return new ScApiError(
    res.status,
    detailMessage(detail, fallback ?? res.statusText ?? 'Request failed'),
    detail,
    data,
  )
}

async function sc<T>(path: string, options: RequestInit = {}): Promise<T> {
  return scRequest<T>(path, options)
}

/**
 * The transport every supply-chain call uses: base URL, admin token, actor
 * headers, ScApiError on refusal. Exported so other API modules
 * (vendorManagementApi.ts) send the same headers and raise the same errors.
 * `raw` returns the Response itself, for downloads such as CSV.
 */
export async function scRequest<T>(path: string, options: RequestInit = {}, opts: { raw?: boolean } = {}): Promise<T> {
  const res = await fetch(`${SC_BASE_URL}${path}`, {
    ...options,
    headers: { ...headers, ...actorHeaders(), ...options.headers },
  })
  if (!res.ok) throw await scError(res)
  if (opts.raw) return res as unknown as T
  if (res.status === 204) return undefined as T
  return res.json()
}

function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') p.set(k, String(v))
  }
  const str = p.toString()
  return str ? `?${str}` : ''
}

async function _downloadBlob(path: string, filename: string): Promise<void> {
  const res = await fetch(`${SC_BASE_URL}${path}`, {
    method: 'GET',
    headers: { 'X-Admin-Token': SC_TOKEN, ...actorHeaders() },
  })
  if (!res.ok) throw await scError(res, 'Failed to generate PDF')
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = filename
  document.body.appendChild(a); a.click()
  document.body.removeChild(a); URL.revokeObjectURL(url)
}

async function _multipartPost<T>(path: string, file: File): Promise<T> {
  const form = new FormData()
  form.append('file', file)
  const res = await fetch(`${SC_BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'X-Admin-Token': SC_TOKEN, ...actorHeaders() },
    body: form,
  })
  if (!res.ok) throw await scError(res)
  return res.json()
}

// ===========================================================================
// SUPPLIERS
// ===========================================================================
export async function fetchSuppliers(opts: { activeOnly?: boolean; role?: string; search?: string } = {}): Promise<SupplierParty[]> {
  return sc(`/api/suppliers${qs({ active_only: opts.activeOnly ?? true, role: opts.role, search: opts.search })}`)
}
export async function fetchSupplierDetail(partyId: string): Promise<SupplierDetail> { return sc(`/api/suppliers/${partyId}`) }
export async function createSupplier(body: SupplierPartyCreate): Promise<SupplierParty> { return sc('/api/suppliers', { method: 'POST', body: JSON.stringify(body) }) }
export async function updateSupplier(partyId: string, body: SupplierPartyUpdate): Promise<SupplierParty> { return sc(`/api/suppliers/${partyId}`, { method: 'PATCH', body: JSON.stringify(body) }) }
export async function deactivateSupplier(partyId: string): Promise<void> { return sc(`/api/suppliers/${partyId}`, { method: 'DELETE' }) }
export async function fetchSupplierChildren(partyId: string): Promise<SupplierParty[]> { return sc(`/api/suppliers/${partyId}/children`) }
export async function fetchSuppliersForInventoryItem(inventoryItemId: string): Promise<SupplierProduct[]> { return sc(`/api/suppliers/by-inventory-item/${encodeURIComponent(inventoryItemId)}`) }
export async function createSupplierAccount(partyId: string, body: Omit<SupplierAccountCreate, 'party_id'>): Promise<SupplierAccount> {
  return sc(`/api/suppliers/${partyId}/accounts`, { method: 'POST', body: JSON.stringify({ ...body, party_id: partyId }) })
}
export async function updateSupplierAccount(accountId: string, body: SupplierAccountUpdate): Promise<SupplierAccount> {
  return sc(`/api/suppliers/accounts/${accountId}`, { method: 'PATCH', body: JSON.stringify(body) })
}
export async function deactivateSupplierAccount(accountId: string): Promise<void> { return sc(`/api/suppliers/accounts/${accountId}`, { method: 'DELETE' }) }
export async function fetchAccountProducts(accountId: string, activeOnly = true): Promise<SupplierProduct[]> {
  return sc(`/api/suppliers/accounts/${accountId}/products${qs({ active_only: activeOnly })}`)
}
export async function createSupplierContact(partyId: string, body: Omit<SupplierContactCreate, 'party_id'>): Promise<SupplierContact> {
  return sc(`/api/suppliers/${partyId}/contacts`, { method: 'POST', body: JSON.stringify({ ...body, party_id: partyId }) })
}
export async function updateSupplierContact(contactId: string, body: SupplierContactUpdate): Promise<SupplierContact> {
  return sc(`/api/suppliers/contacts/${contactId}`, { method: 'PATCH', body: JSON.stringify(body) })
}
export async function deleteSupplierContact(contactId: string): Promise<void> { return sc(`/api/suppliers/contacts/${contactId}`, { method: 'DELETE' }) }
export async function createSupplierProduct(body: Omit<SupplierProduct, 'id' | 'is_active' | 'created_at'>): Promise<SupplierProduct> {
  return sc('/api/suppliers/products', { method: 'POST', body: JSON.stringify(body) })
}
export async function updateSupplierProduct(productId: string, body: Partial<Pick<SupplierProduct, 'supplier_sku' | 'unit_cost' | 'case_pack_size' | 'minimum_order_qty' | 'lead_time_days' | 'is_primary_supplier' | 'is_active' | 'notes'>>): Promise<SupplierProduct> {
  return sc(`/api/suppliers/products/${productId}`, { method: 'PATCH', body: JSON.stringify(body) })
}
export async function deactivateSupplierProduct(productId: string): Promise<void> { return sc(`/api/suppliers/products/${productId}`, { method: 'DELETE' }) }

export interface VariantSearchResult {
  inventory_item_id: string
  variant_id: string
  title: string
  isbn: string
  vendor: string
  // Catalog placement — the backend has always returned these.
  account_id?: string | null
  party_id?: string | null
  is_wholesaler?: boolean
  /**
   * Scoped searches only: the title is in scope because it is listed as an
   * alternate for the PO's supplier (supply-chain-service migration 074,
   * docs/ALTERNATE_SUPPLIERS.md). party_id still names its default supplier.
   */
  is_alternate?: boolean
}
/**
 * Catalogue search for adding a title to a PO.
 *
 * `orderableOnly` drops titles whose Shopify status is DRAFT or ARCHIVED
 * (VENDOR_MANAGEMENT.md §4.0), which the backend refuses on a regular PO. Set
 * it when building or adding to a non-ad-hoc PO. Never set it for receiving
 * lookups, and not for ad hoc POs (exempt server-side: they record stock that
 * already arrived), so a delivered book can always be found.
 */
export async function searchVariants(query: string, partyId?: string | null, opts: { orderableOnly?: boolean } = {}): Promise<VariantSearchResult[]> {
  return sc(`/api/suppliers/products/search${qs({ q: query, party_id: partyId ?? undefined, limit: 15, orderable_only: opts.orderableOnly || undefined })}`)
}

// ── Edelweiss publishers → suppliers (supply-chain-service docs/PUBLISHER_SUPPLIERS.md) ──
export interface PublisherSupplier {
  party_id: string
  supplier_name: string
  /** What to write as the Shopify vendor, exactly as given. */
  vendor: string
}
export interface PublisherMatch {
  publisher: string
  /** A pick staff saved, a profile with the same name, or no match. */
  source: 'saved' | 'profile_name' | null
  supplier: PublisherSupplier | null
  reason: string | null
  /** Why there is no supplier, written for staff. */
  message: string | null
}
/** Up to 1,000 names. Results come back in the same order. */
export async function lookupPublishers(publishers: string[]): Promise<PublisherMatch[]> {
  const { results } = await sc<{ results: PublisherMatch[] }>('/api/suppliers/publishers/lookup', { method: 'POST', body: JSON.stringify({ publishers }) })
  return results
}
/** Suppliers with an active ordering account. */
export async function fetchPublisherChoices(): Promise<PublisherSupplier[]> {
  return (await sc<{ suppliers: PublisherSupplier[] }>('/api/suppliers/publishers/choices')).suppliers
}
/** Saving the same publisher again replaces the old pick. */
export async function savePublisherSupplier(publisher: string, partyId: string): Promise<{ publisher: string; supplier: PublisherSupplier }> {
  return sc('/api/suppliers/publishers', { method: 'PUT', body: JSON.stringify({ publisher, party_id: partyId }) })
}

// ── Title imprints (supply-chain-service docs/TITLE_IMPRINTS.md) ──
/**
 * Record who published a title, as Edelweiss prints it. Safe to repeat. Any
 * success counts, even `saved: false`: staff had already corrected the title.
 */
export async function saveTitleImprint(
  inventoryItemId: string, body: { imprint: string; isbn: string; parent_publisher?: string },
): Promise<void> {
  await sc(`/api/suppliers/products/${encodeURIComponent(inventoryItemId.split('/').pop()!)}/imprint`, {
    method: 'PUT', body: JSON.stringify({ ...body, source: 'edelweiss' }), signal: AbortSignal.timeout(20_000),
  })
}

export async function lookupProductByISBN(isbn: string): Promise<VariantSearchResult[]> { return sc(`/api/suppliers/products/search${qs({ q: isbn, limit: 5 })}`) }

// ── Alternate suppliers for a title (supply-chain-service docs/ALTERNATE_SUPPLIERS.md) ──
// A title keeps one default supplier; an alternate only lets a PO under that
// supplier carry it. Returns and reporting stay with the default.
export interface AlternateTitle {
  inventory_item_id: string
  title: string | null
  isbn: string | null
  default_party_id: string | null
  default_party_name: string | null
  notes: string | null
  created_by: string | null
  created_at: string
}
export async function fetchAlternateTitles(partyId: string): Promise<AlternateTitle[]> {
  return sc(`/api/suppliers/${partyId}/alternate-titles`)
}
export async function addAlternateTitle(partyId: string, inventoryItemId: string, notes?: string): Promise<AlternateTitle> {
  return sc(`/api/suppliers/${partyId}/alternate-titles`, {
    method: 'POST', body: JSON.stringify({ inventory_item_id: inventoryItemId, notes: notes || undefined }),
  })
}
export async function removeAlternateTitle(partyId: string, inventoryItemId: string): Promise<void> {
  return sc(`/api/suppliers/${partyId}/alternate-titles${qs({ inventory_item_id: inventoryItemId })}`, { method: 'DELETE' })
}

/**
 * When a title can't be registered (VENDOR_MANAGEMENT.md §4.0), `reason` says
 * why and `message` says it in plain words, naming the supplier; show
 * `message`. `unrecognized_vendor` stays true for older code.
 */
export type UnregisteredReason = 'no_vendor' | 'no_supplier' | 'no_active_account'

export interface ShopifyLookupResult {
  found: boolean
  registered: boolean
  not_in_shopify?: boolean
  unrecognized_vendor?: boolean
  reason?: UnregisteredReason
  message?: string
  party_id?: string | null
  party_name?: string | null
  vendor?: string
  title?: string
  isbn?: string
  inventory_item_id?: string
  variant_id?: string
  shopify_status?: string
  record?: { id: string; inventory_item_id: string; variant_id: string; title: string | null; isbn: string | null; vendor: string | null; is_active: boolean }
}
export async function searchShopifyByISBN(isbn: string): Promise<ShopifyLookupResult> { return sc(`/api/suppliers/products/search-shopify${qs({ isbn })}`) }
export async function syncSingleProduct(isbn: string): Promise<{ synced: boolean; not_in_shopify?: boolean; unrecognized_vendor?: boolean; reason?: UnregisteredReason; message?: string; vendor?: string; title?: string; inventory_item_id?: string; record?: unknown }> {
  return sc(`/api/suppliers/sync/product${qs({ isbn })}`, { method: 'POST' })
}

// ===========================================================================
// PURCHASE ORDERS
// ===========================================================================
export async function fetchPurchaseOrders(opts: { status?: string; supplierAccountId?: string; locationId?: string; isAdHoc?: boolean; search?: string; limit?: number; offset?: number } = {}): Promise<PurchaseOrder[]> {
  return sc(`/api/purchase-orders${qs({ status: opts.status, supplier_account_id: opts.supplierAccountId, location_id: opts.locationId, is_ad_hoc: opts.isAdHoc, search: opts.search, limit: opts.limit ?? 100, offset: opts.offset ?? 0 })}`)
}
export async function fetchPurchaseOrderDetail(poId: string): Promise<PurchaseOrderDetail> { return sc(`/api/purchase-orders/${poId}`) }
export async function createPurchaseOrder(body: { supplier_account_id: string; destination_location_id: string; status?: string; po_number?: string; po_number_prefix?: string; ordered_at?: string; expected_at?: string; notes?: string; is_ad_hoc?: boolean; ad_hoc_source?: string; informal_ref?: string; is_drop_ship?: boolean; drop_ship_venue_id?: string; drop_ship_address?: string; is_b2b?: boolean; b2b_customer_id?: string; is_test?: boolean }): Promise<PurchaseOrder> {
  return sc('/api/purchase-orders', { method: 'POST', body: JSON.stringify(body) })
}
export async function updatePurchaseOrder(poId: string, body: Partial<{ status: string; ordered_at: string; expected_at: string; notes: string; po_number: string; is_ad_hoc: boolean; ad_hoc_source: string; informal_ref: string }>): Promise<PurchaseOrder> {
  return sc(`/api/purchase-orders/${poId}`, { method: 'PATCH', body: JSON.stringify(body) })
}
export async function cancelPurchaseOrder(poId: string): Promise<void> { return sc(`/api/purchase-orders/${poId}`, { method: 'DELETE' }) }
export async function discardPurchaseOrder(poId: string): Promise<void> { return sc(`/api/purchase-orders/${poId}/discard`, { method: 'POST' }) }
export async function submitPurchaseOrder(poId: string): Promise<PurchaseOrder> { return sc(`/api/purchase-orders/${poId}/submit`, { method: 'POST' }) }
export async function confirmPurchaseOrder(poId: string): Promise<PurchaseOrder> { return sc(`/api/purchase-orders/${poId}/confirm`, { method: 'POST' }) }
export async function archiveTestPOs(): Promise<{ archived_count: number }> { return sc('/api/purchase-orders/archive-test-pos', { method: 'POST' }) }
export const submitPO = submitPurchaseOrder
export async function addPOLine(poId: string, body: Omit<PurchaseOrderLine, 'id' | 'purchase_order_id' | 'quantity_received' | 'quantity_backordered' | 'quantity_cancelled' | 'status' | 'created_at'>): Promise<void> {
  return sc(`/api/purchase-orders/${poId}/lines`, { method: 'POST', body: JSON.stringify({ ...body, purchase_order_id: poId }) })
}
export async function createPOLine(poId: string, body: { inventory_item_id: string; variant_id: string; quantity_ordered: number; unit_cost?: number; notes?: string }): Promise<PurchaseOrderLine> {
  return sc(`/api/purchase-orders/${poId}/lines`, { method: 'POST', body: JSON.stringify({ ...body, purchase_order_id: poId }) })
}

/**
 * Update a PO line.
 *
 * Since 2026-11-02 the backend routes quantity_ordered changes through the
 * update_po_line_audited RPC, which enforces a floor (PO_LINE_AUDIT.md §2):
 *
 *   quantity_ordered >= received - replaced + damaged + cancelled
 *
 * A change below the floor is refused with a 409 whose detail is an object
 * carrying `message` and `minimum_quantity_ordered`. Catch ScApiError and read
 * `err.data.minimum_quantity_ordered` to tell staff the lowest value allowed
 * rather than only that it failed.
 *
 * A line already below its floor may still be edited, but only in a direction
 * that shrinks the shortfall — in practice, upward.
 *
 * notes, status, unit_cost and quantity_backordered are not floor-checked.
 *
 * `reason` is optional free text (up to 2000 chars), recorded on the change row
 * in purchase_order_line_changes. It is not a column on the line. The body is
 * bound exactly: the backend silently drops fields it does not know.
 */
export async function updatePOLine(lineId: string, body: Partial<{ unit_cost: number; quantity_ordered: number; quantity_backordered: number; quantity_cancelled: number; status: string; notes: string; reason: string }>): Promise<void> {
  return sc(`/api/purchase-orders/lines/${lineId}`, { method: 'PATCH', body: JSON.stringify(body) })
}
export async function removePOLine(lineId: string): Promise<void> { return sc(`/api/purchase-orders/lines/${lineId}`, { method: 'DELETE' }) }

/**
 * One recorded change to a PO line, from purchase_order_line_changes
 * (PO_LINE_AUDIT.md §4). The endpoint returns a bare array already ordered
 * newest-first by `seq` — do not re-sort by changed_at. `seq` is the strict
 * write order; timestamps can tie inside a single transaction.
 *
 * old_value / new_value carry only the changed columns, except on insert and
 * delete where they hold the full row.
 *
 * The line id is not echoed back: it is the one in the URL.
 */
export interface POLineChange {
  /** Strict write order. Sort key. */
  seq: number
  change_type: string
  /** Column names this change touched. */
  fields_changed: string[] | null
  old_value: Record<string, unknown> | null
  new_value: Record<string, unknown> | null
  reason: string | null
  /** CLIENT-ASSERTED, NOT AUTHENTICATED — who the dashboard said was signed in. */
  asserted_actor_email: string | null
  /** CLIENT-ASSERTED, NOT AUTHENTICATED. */
  asserted_actor_role: string | null
  /** CLIENT-ASSERTED, NOT AUTHENTICATED — the PIN-picked staff member on a shared terminal (migration 064). */
  asserted_staff_id?: string | null
  /** CLIENT-ASSERTED, NOT AUTHENTICATED. Decoded display name. */
  asserted_staff_name?: string | null
  /** Write path, e.g. api:update_po_line. Present whether or not actor headers arrived. */
  source: string | null
  db_role: string | null
  changed_at: string
}
export async function fetchPOLineChanges(lineId: string, limit = 50): Promise<POLineChange[]> {
  return sc(`/api/purchase-orders/lines/${lineId}/changes${qs({ limit })}`)
}

/**
 * A quantity-entry warning, or what the operator did about it
 * (PO_LINE_AUDIT.md §3).
 *
 * Always log `warning_shown` as well as the outcome. Without it there is no
 * denominator and the override rate cannot be computed — which is the whole
 * point of the log, per PO_QUANTITY_ENTRY.md §4.
 *
 * `client_event_id` makes the write idempotent, so retries cannot double-count.
 * `flow_id` ties a shown warning to its outcome before a PO id exists.
 *
 * The backend rejects unknown fields, so anything extra belongs in `context` —
 * the entered quantity included.
 */
export type POEntryEventType = 'warning_shown' | 'warning_overridden' | 'warning_heeded'

export interface POEntryEvent {
  /** uuid, unique per event. Retry-safe. */
  client_event_id: string
  event_type: POEntryEventType
  /** snake_case rule id, e.g. single_line_qty_one. */
  warning_code: string
  /** ISO 8601 with offset, from the client clock. */
  occurred_at: string
  /** uuid linking a shown warning to its outcome. */
  flow_id?: string
  purchase_order_id?: string
  purchase_order_line_id?: string
  inventory_item_id?: string
  /** Defaults to po_builder server-side. */
  surface?: string
  /** Free-form, under 8 KB. Put quantity_ordered here. */
  context?: Record<string, unknown>
}

export interface POEntryEventResult { recorded: number; duplicates: number }

const PO_ENTRY_EVENT_BATCH_MAX = 50

/**
 * Record one or more entry events. The endpoint takes a batch wrapper and
 * caps each call at 50, so longer runs are split and the counts summed.
 */
export async function recordPOEntryEvents(events: POEntryEvent[]): Promise<POEntryEventResult> {
  const total: POEntryEventResult = { recorded: 0, duplicates: 0 }
  if (events.length === 0) return total

  for (let i = 0; i < events.length; i += PO_ENTRY_EVENT_BATCH_MAX) {
    const batch = events.slice(i, i + PO_ENTRY_EVENT_BATCH_MAX)
    const res = await sc<POEntryEventResult>('/api/purchase-orders/entry-events', {
      method: 'POST',
      body: JSON.stringify({ events: batch }),
    })
    total.recorded   += res?.recorded   ?? 0
    total.duplicates += res?.duplicates ?? 0
  }
  return total
}

export interface POLookupResult extends PurchaseOrder { match_type: 'exact' | 'fuzzy' }
export async function lookupPurchaseOrders(opts: { poNumber?: string; supplierName?: string }): Promise<POLookupResult[]> {
  return sc(`/api/purchase-orders/lookup${qs({ po_number: opts.poNumber, supplier_name: opts.supplierName })}`)
}
export async function downloadPOPdf(poId: string, poNumber: string): Promise<void> { return _downloadBlob(`/api/purchase-orders/${poId}/pdf`, poPdfFilename(poNumber)) }
export async function downloadReceiptPdf(receiptId: string): Promise<void> {
  const shortId = receiptId.slice(0, 8).toUpperCase()
  return _downloadBlob(`/api/receiving/${receiptId}/pdf`, `KAL-RECEIPT-${shortId}.pdf`)
}

// Order-image → draft PO lines (#56). Used by the PO builder's image-scan path.
// Reuses the receiving vision parser server-side, then resolves each parsed
// ISBN to a catalog product so matched lines arrive ready to add to a PO.
//
// Quantities: `quantity` is the printed SHIPPED quantity (or the document's only
// quantity column) and is kept for back-compat with the PO builder scan path.
// `quantity_ordered` is non-null only when the document prints a separate
// ordered column (e.g. HBG packing lists: QUANTITY ORDERED vs QUANTITY SHIPPED).
//
// ISBN checking: `scanned_isbn` is what the document printed on the line;
// `component_isbns` are ISBNs found on sub-rows beneath it (e.g. HBG
// "BOM Component : <isbn> : ... : 20"), which the parser attaches to the parent
// instead of emitting as lines. `isbn_source` says which one resolved.
// Price: `unit_price` is the publisher MSRP per unit printed on the document
// (HBG: the PRICE column). KAL does not track cost — see supply-chain-service
// docs/PRICING_FIELDS.md. From the 2026-10 backend `unit_cost` is a deprecated
// alias with the same value; older backends put whatever figure the parser read
// (often a discounted net price) in `unit_cost`, so never read price from it.
// All of these are optional so an older backend still type-checks.
export interface OrderLineComponent { isbn: string; quantity_per_unit: number | null; occurrences: number }
export type OrderLineFlag =
  | 'no_isbn'                  // nothing ISBN-like was read
  | 'isbn_checksum_invalid'    // printed ISBN fails the ISBN-13 check digit (likely misread)
  | 'primary_isbn_unmatched'   // printed ISBN is not in the catalog
  | 'component_isbns_present'  // sub-row ISBNs exist — the printed one may be a pack/set code
  | 'component_isbn_used'      // resolved via a sub-row ISBN, not the printed one
export interface ParsedOrderLine {
  isbn: string | null; title: string | null; supplier_sku: string | null
  quantity: number | null; unit_cost: number | null; confidence: number; needs_review: boolean
  quantity_shipped?: number | null
  quantity_ordered?: number | null
  unit_price?: number | null
  scanned_isbn?: string | null
  scanned_title?: string | null
  isbn_checksum_ok?: boolean | null
  isbn_source?: 'document' | 'component' | null
  component_isbns?: OrderLineComponent[]
  flags?: OrderLineFlag[]
}
export interface MatchedOrderLine extends ParsedOrderLine {
  inventory_item_id: string; variant_id: string; vendor: string | null
}
export interface OrderImageParseResult {
  matched: MatchedOrderLine[]; unmatched: ParsedOrderLine[]
  supplier_name: string | null
  supplier_guess: { party_id: string; name: string; matched_on: string } | null
  invoice_number: string | null; invoice_date: string | null
  // KAL-facing PO reference read off the document (e.g. an Ingram iPage export's
  // "PO Number" column). The document-import PO flow prefills informal_ref from
  // this; confidence is "high" only when it came from a clearly-labelled field.
  po_reference: string | null; po_reference_confidence: 'high' | 'medium' | 'low' | null
  matched_count: number; unmatched_count: number; stub: boolean
}
export async function parseOrderImage(file: File): Promise<OrderImageParseResult> { return _multipartPost('/api/purchase-orders/parse-order-image', file) }

// ===========================================================================
// B2B CUSTOMERS (directory)
// ===========================================================================
export async function fetchB2bCustomers(opts: { activeOnly?: boolean; search?: string } = {}): Promise<B2bCustomer[]> {
  return sc(`/api/b2b-customers${qs({ active_only: opts.activeOnly ?? true, search: opts.search })}`)
}
export async function fetchB2bCustomer(customerId: string): Promise<B2bCustomer> { return sc(`/api/b2b-customers/${customerId}`) }
export async function createB2bCustomer(body: B2bCustomerCreate): Promise<B2bCustomer> { return sc('/api/b2b-customers', { method: 'POST', body: JSON.stringify(body) }) }
export async function updateB2bCustomer(customerId: string, body: Partial<B2bCustomerCreate & { is_active: boolean }>): Promise<B2bCustomer> { return sc(`/api/b2b-customers/${customerId}`, { method: 'PATCH', body: JSON.stringify(body) }) }
export async function deactivateB2bCustomer(customerId: string): Promise<void> { return sc(`/api/b2b-customers/${customerId}`, { method: 'DELETE' }) }

// ===========================================================================
// RECEIVING
// ===========================================================================
export async function receiveOrder(body: ReceiveRequest): Promise<ReceiveResult> { return sc('/api/receiving', { method: 'POST', body: JSON.stringify(body) }) }
export async function fetchReceiptsForPO(poId: string): Promise<Receipt[]> { return sc(`/api/receiving/po/${poId}`) }
export async function fetchReceipt(receiptId: string): Promise<{ receipt: Receipt; lines: unknown[] }> { return sc(`/api/receiving/${receiptId}`) }
export async function fetchReceiptHistory(opts: { limit?: number; status?: string; search?: string } = {}): Promise<unknown[]> {
  return sc(`/api/receiving/history${qs({ limit: opts.limit ?? 100, status: opts.status, search: opts.search })}`)
}
export async function resolveDamage(poLineId: string, resolution: DamageResolution): Promise<{ po_line_id: string; damage_resolution: DamageResolution; line_status: string; po_status: string; updated: boolean }> {
  return sc(`/api/receiving/lines/${poLineId}/damage`, { method: 'PATCH', body: JSON.stringify({ damage_resolution: resolution }) })
}

// Supply status — records publisher-side fulfillment issues noted during receiving (#32).
// backordered:  supplier has stock, will ship later — line stays open
// out_of_stock: supplier temporarily has no stock, no committed date — line stays open
// out_of_print: title discontinued, line will not fulfill — terminal, closes the line
export type SupplyStatus = 'backordered' | 'out_of_stock' | 'out_of_print'

export async function updateSupplyStatus(
  poLineId: string,
  body: { supply_status: SupplyStatus | 'clear'; quantity_affected?: number; note?: string }
): Promise<{ po_line_id: string; supply_status: string; quantity_affected: number; line_status: string; po_status: string; note: string | null; updated: boolean }> {
  return sc(`/api/receiving/lines/${poLineId}/supply`, { method: 'PATCH', body: JSON.stringify(body) })
}

/**
 * ISBN-based PO matching (#35).
 * Sends ISBNs extracted from a scanned slip to the backend, which scores
 * open POs by how many of those ISBNs appear on their open lines.
 * Works without a PO number on the slip — the ISBN list is enough.
 */
export interface ReconciliationLine {
  isbn:               string | null
  title:              string | null
  // 'matched_fuzzy' = recovered from an OCR-misread slip line via backend fuzzy
  // matching (#24). Treated like 'matched' for receiving, but surfaced for human
  // confirmation since the slip ISBN/title didn't exactly match the catalog.
  status:             'matched' | 'matched_fuzzy' | 'on_slip_only' | 'on_po_only'
  slip_qty:           number
  po_qty:             number       // remaining to receive on the PO line
  po_ordered?:        number
  po_received?:       number
  delta:              number | null // slip_qty - po_qty; null for on_po_only
  po_line_id:         string | null
  inventory_item_id:  string | null
  // Fuzzy-recovery metadata — present only when status === 'matched_fuzzy'.
  match_method?:        'fuzzy_isbn' | 'fuzzy_title' | 'fuzzy_isbn+title'
  match_score?:         number       // 0–1 recovery confidence, for display
  recovered_isbn?:      string        // the real catalog ISBN that was matched
  original_slip_isbn?:  string        // the misread ISBN the slip actually carried
  original_slip_title?: string | null // the slip title that aided recovery
}

export interface SlipMatchCandidate {
  po_id:          string
  po_number:      string
  status:         string
  informal_ref:   string | null
  supplier_name:  string | null
  account_label:  string | null
  is_ad_hoc:      boolean
  is_test:        boolean
  slip_coverage:  number   // 0–1: fraction of slip ISBNs found on PO
  po_coverage:    number   // 0–1: fraction of open PO lines covered by slip
  overlap_count:  number
  slip_total:     number
  po_open_total:  number
  reconciliation: ReconciliationLine[]
}

export interface SlipMatchResult {
  candidates:      SlipMatchCandidate[]
  strong_match:    string | null   // po_id of top candidate if slip_coverage ≥ 0.80
  slip_isbn_count: number
}

export async function matchSlipToPO(body: {
  isbns: string[]
  quantities: Record<string, number>
  titles?: Record<string, string>   // isbn → slip title; enables OCR fuzzy recovery (#24)
}): Promise<SlipMatchResult> {
  return sc('/api/receiving/match-slip', { method: 'POST', body: JSON.stringify(body) })
}

export interface ParsedSlipLine { isbn: string | null; title: string | null; supplier_sku: string | null; quantity: number | null; unit_cost: number | null; extended_cost?: number | null; confidence: number; needs_review: boolean }
export interface SlipParseResult { lines: ParsedSlipLine[]; stub: boolean; invoice_number?: string | null; invoice_date?: string | null; supplier_name?: string | null; invoice_total?: number | null; confidence?: number }
export interface POCandidate { id: string; po_number: string; status: string; informal_ref: string | null; supplier_account_id: string; destination_location_id: string; supplier_name: string | null; account_label: string | null; match_type: 'exact' | 'informal_ref' }
export interface ParseAndLookupResult extends SlipParseResult { po_reference: string | null; po_reference_confidence: 'high' | 'medium' | 'low' | null; po_candidates: POCandidate[] }
export async function parsePackingSlip(file: File): Promise<SlipParseResult> { return _multipartPost('/api/receiving/parse-packing-slip', file) }
export async function parseAndLookup(file: File): Promise<ParseAndLookupResult> { return _multipartPost('/api/receiving/parse-and-lookup', file) }

export interface ReceiptRecord { id: string; purchase_order_id: string; location_id: string; receipt_type: string; status: string; notes: string | null; received_at: string; shopify_adjustment_group_id: string | null }
export interface ReceiptLineRecord { id: string; receipt_id: string; purchase_order_line_id: string; inventory_item_id: string; quantity_received: number; restock_applied_at: string | null; damage_applied_at: string | null; status: string; error_message: string | null; shopify_group_id?: string; delta?: number }
export async function fetchPOReceipts(poId: string): Promise<ReceiptRecord[]> { return sc(`/api/receiving/po/${poId}`) }
export async function fetchReceiptLines(receiptId: string): Promise<{ receipt: ReceiptRecord; lines: ReceiptLineRecord[] }> { return sc(`/api/receiving/${receiptId}`) }

// ===========================================================================
// NEEDS-ATTENTION STANDING CHECKS
// ===========================================================================

/**
 * Titles that are physically in stock while customer orders sit unfulfilled
 * beyond a threshold (default 2 days) — "backordered but never shipped".
 *
 * Distinct from the receiving-time warning, which only fires when a box
 * arrives. A title on the shelf for a month with an order waiting never passes
 * through receiving again, so this standing check is the only thing that
 * surfaces it.
 *
 * This is a FULFILLMENT problem and KAL has no shipping module — fulfillment
 * happens in Shopify and ShipStation. Hence the admin deep links: the dashboard
 * surfaces the problem and hands off to where the work is actually done. No
 * customer data is carried; staff see the customer in the Shopify order itself.
 *
 * The backend caches this for 24h because ageing orders means paginating
 * Shopify's orders API. `as_of` is when the numbers were computed and `stale`
 * means a recompute failed and the last good answer is being served — surface
 * both rather than implying the count is live.
 */
export interface StockWaitingOrder {
  order_id:     string | null
  order_name:   string | null   // e.g. "#1042"
  created_at:   string | null
  units:        number
  days_waiting: number | null
  admin_url:    string | null   // null when the link can't be built — render plain
}

export interface StockWaitingItem {
  variant_id:        string
  title:             string | null
  isbn:              string | null
  on_hand:           number
  committed:         number | null
  units_waiting:     number
  orders_waiting:    number
  oldest_order_name: string | null
  oldest_order_at:   string | null
  days_waiting:      number | null
  product_admin_url: string | null
  orders:            StockWaitingOrder[]
  // True when the title has more waiting orders than are listed in `orders`;
  // the totals above still count every one of them.
  orders_truncated:  boolean
}

export interface StockWaitingResult {
  count:        number
  items:        StockWaitingItem[]
  as_of:        string | null
  stale:        boolean
  min_age_days: number
  cached:       boolean
}

export async function fetchStockWaiting(
  opts: { minAgeDays?: number; refresh?: boolean } = {}
): Promise<StockWaitingResult> {
  return sc(`/api/attention/stock-waiting${qs({ min_age_days: opts.minAgeDays, refresh: opts.refresh })}`)
}

/**
 * Vendors needing setup (VENDOR_MANAGEMENT.md §4.3, supply-chain-service#120).
 *
 * A Shopify vendor whose active titles cannot be ordered: no supplier claims
 * it, or the one that does has no active account. Staff clear each request by
 * attaching the vendor to an existing supplier, setting up a supplier for it
 * (which revives an account-less record that already claims it rather than
 * duplicating it), or ignoring it with a reason.
 *
 * Preview first, always: it takes the same body as resolve and changes
 * nothing. Resolve is one database transaction; it all happens or none does.
 * Resolve and ignore carry the actor headers like every other write here.
 *
 * Refusals are {detail: {error, message, ...details}}, so ScApiError.data.error
 * names the case and ScApiError.text is the message to show. Since
 * supply-chain-service#122 preview blockers carry the same `message`, and
 * previewing a request that is no longer open is a 409 request_not_open, like
 * resolve.
 */
export type VendorSetupRole =
  'publisher' | 'distributor' | 'small_press' | 'direct' | 'restaurant' | 'author' | 'other'

export interface VendorSetupSuggestion {
  party_id: string
  party_name: string
  reason: string
  has_active_account: boolean
}

export interface VendorSetupItem {
  id: string
  vendor: string
  active_titles: number
  total_titles: number
  titles_sold_24m: number
  units_24m: number
  last_sale: string | null
  /** isbn can be null or a non-ISBN SKU (e.g. damaged-copy variants). */
  sample_titles: { title: string | null; isbn: string | null }[]
  suggestion: VendorSetupSuggestion | null
  first_seen_at: string
  last_seen_at: string
}

export interface VendorSetupList {
  /** Every open request; items is capped by limit. */
  count: number
  items: VendorSetupItem[]
  as_of: string
}

export interface VendorSetupCreate {
  name: string
  roles?: VendorSetupRole[]
  account_number?: string
  account_label?: string
  ordering_method?: string
  parent_id?: string
  location_id?: string
  notes?: string
}

/** Exactly one of party_id (attach) or create. */
export type VendorSetupBody =
  | { party_id: string; reason?: string }
  | { create: VendorSetupCreate; reason?: string }

export interface VendorSetupBlocker {
  error: string
  /** Since #122: the wording resolve would refuse with (an unknown code: the code). */
  message?: string
  [detail: string]: unknown
}

export interface VendorSetupPlan {
  request_id: string
  vendor: string
  action: 'attach' | 'create' | 'ignore'
  destination?: {
    party_id?: string | null
    party_name?: string | null
    account_id?: string | null
    account_label?: string | null
    /** Resolve, since migration 068: true only when a supplier was inserted. */
    new?: boolean
    /** Resolve, since migration 068: true when an existing record was brought back. */
    revived?: boolean
    revives_party_id?: string | null
    revives_party_name?: string | null
  }
  /** Every catalogue item that moves: titles_with_isbn + items_without_isbn. */
  titles_to_move?: number
  /** Since migration 068: items whose barcode is an ISBN-10/13. */
  titles_with_isbn?: number
  /** Since migration 068: damaged-copy variants, other SKUs, blank barcodes. They move too. */
  items_without_isbn?: number
  /** Up to 100; titles_to_move is the full count. */
  moves?: { title: string | null; isbn: string | null; from_account: string | null; from_account_active?: boolean | null }[]
  codes_removed_from?: { party_id: string; party_name: string; code: string }[]
  blockers: VendorSetupBlocker[]
  applied: boolean
  code_added?: boolean
  occupants_consolidated?: number
}

export async function fetchVendorSetup(limit = 200): Promise<VendorSetupList> {
  return sc(`/api/attention/vendor-setup${qs({ limit })}`)
}
export async function previewVendorSetup(requestId: string, body: VendorSetupBody): Promise<VendorSetupPlan> {
  return sc(`/api/attention/vendor-setup/${encodeURIComponent(requestId)}/preview`, { method: 'POST', body: JSON.stringify(body) })
}
export async function resolveVendorSetup(requestId: string, body: VendorSetupBody): Promise<VendorSetupPlan> {
  return sc(`/api/attention/vendor-setup/${encodeURIComponent(requestId)}/resolve`, { method: 'POST', body: JSON.stringify(body) })
}
export async function ignoreVendorSetup(requestId: string, reason: string): Promise<VendorSetupPlan> {
  return sc(`/api/attention/vendor-setup/${encodeURIComponent(requestId)}/ignore`, { method: 'POST', body: JSON.stringify({ reason }) })
}

// ===========================================================================
// TRANSFERS
// ===========================================================================
export async function fetchTransfers(opts: { status?: string; fromLocationId?: string; toLocationId?: string; includeArchived?: boolean; limit?: number; offset?: number } = {}): Promise<InventoryTransfer[]> {
  return sc(`/api/transfers${qs({ status: opts.status, from_location_id: opts.fromLocationId, to_location_id: opts.toLocationId, include_archived: opts.includeArchived, limit: opts.limit ?? 100, offset: opts.offset ?? 0 })}`)
}
export async function fetchTransferDetail(transferId: string): Promise<TransferDetail> { return sc(`/api/transfers/${transferId}`) }
export async function dispatchTransfer(body: { from_location_id: string; to_location_id: string; lines: Array<{ inventory_item_id: string; variant_id: string; quantity_sent: number }>; notes?: string; is_test?: boolean }): Promise<TransferResult> {
  return sc('/api/transfers', { method: 'POST', body: JSON.stringify(body) })
}
export async function receiveTransfer(transferId: string, body: { lines: Array<{ transfer_line_id: string; inventory_item_id: string; quantity_received: number; quantity_damaged?: number }>; notes?: string }): Promise<TransferResult> {
  return sc(`/api/transfers/${transferId}/receive`, { method: 'POST', body: JSON.stringify({ transfer_id: transferId, ...body }) })
}
export async function cancelTransfer(transferId: string): Promise<void> { return sc(`/api/transfers/${transferId}`, { method: 'DELETE' }) }
export async function archiveTestTransfers(): Promise<{ archived_count: number }> { return sc('/api/transfers/archive-test-transfers', { method: 'POST' }) }

// ===========================================================================
// RECONCILIATION
// ===========================================================================
export async function fetchInventoryEvents(opts: { status?: string; sourceType?: string; inventoryItemId?: string; limit?: number; offset?: number } = {}): Promise<unknown[]> {
  return sc(`/api/inventory-events${qs({ status: opts.status, source_type: opts.sourceType, inventory_item_id: opts.inventoryItemId, limit: opts.limit ?? 100, offset: opts.offset ?? 0 })}`)
}
export async function fetchFlaggedSnapshots(): Promise<unknown[]> { return sc('/api/reconciliation/snapshots?flagged_only=true') }

// ===========================================================================
// SUPPLIER SYNC
// ===========================================================================
export interface SupplierSyncResult { run_at: string; shopify_product_count: number; new_parties_created: number; new_products_created: number; stale_products_deactivated: number; unrecognized_vendors: string[]; unrecognized_count: number; duration_seconds: number; error_message: string | null }
export async function triggerSupplierSync(): Promise<SupplierSyncResult> { return sc('/api/suppliers/sync', { method: 'POST' }) }
export async function fetchSupplierSyncLog(limit = 10): Promise<SupplierSyncResult[]> { return sc(`/api/suppliers/sync/log?limit=${limit}`) }
export async function fetchUnrecognizedVendors(): Promise<{ run_at: string | null; unrecognized_vendors: string[]; unrecognized_count: number }> { return sc('/api/suppliers/sync/unrecognized') }

// ===========================================================================
// LOCATIONS
// ===========================================================================
export interface Location { id: string; name: string; address: string | null; is_active: boolean; is_fulfillment: boolean; is_seasonal: boolean; active_from: string | null; active_until: string | null; shopify_synced_at: string | null }
export interface LocationSyncResult { synced: number; created: number; updated: number; deactivated: number }
export async function fetchLocations(): Promise<Location[]> { return sc('/api/locations') }
export async function syncLocations(): Promise<LocationSyncResult> { return sc('/api/locations/sync', { method: 'POST' }) }
