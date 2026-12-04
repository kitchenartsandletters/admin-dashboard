// AccountFormModal.tsx
// Add an ordering account to a supplier, or edit any one of its accounts
// (not only the primary). Opened from the supplier profile's Accounts list.
//
//   Add   POST  /api/suppliers/{party_id}/accounts   (new accounts are active)
//   Edit  PATCH /api/suppliers/accounts/{id}         changed fields only, with
//                                                    is_active from the switch
//
// Backend behaviour this works with (supplier_routes.py, 2026-12-04):
//   - PATCH drops null / empty fields, so a field can be changed but not
//     cleared. Clearing one is refused here with a plain message rather than
//     appearing to save (backend ask).
//   - is_primary: true clears is_primary on the supplier's other accounts.
//     Primary is changed with the profile's "Make primary", not here, except
//     when adding an account.
//
// Found 2026-12-04: Cooking Lab's only account was inactive, nothing in the
// dashboard could switch it on, and the vendor-code preview couldn't move the
// Modernist Cuisine titles there.

import { useEffect, useState, type ReactNode } from 'react'
import ModalShell from '../../components/ModalShell'
import {
  createSupplierAccount, fetchSupplierDetail, updateSupplierAccount,
} from '../../api/supplyChainApi'
import { errorText } from '../../api/vendorManagementApi'
import {
  ORDERING_METHOD_LABELS, type OrderingMethod, type SupplierAccount, type SupplierAccountUpdate,
} from './supplierTypes'

interface Props {
  partyId: string
  partyName: string
  /** Edit this account; omit to add one. */
  accountId?: string
  /** When adding: whether the supplier already has an active primary account. */
  hasActivePrimary?: boolean
  onClose: () => void
  onSaved: () => void
}

interface Fields {
  label: string
  account_number: string
  ordering_method: OrderingMethod | ''
  ordering_email: string
  ordering_url: string
  ship_from_address: string
  freight_terms: string
  min_order_amount: string
  notes: string
  is_active: boolean
  is_primary: boolean
}

type TextKey = Exclude<keyof Fields, 'is_active' | 'is_primary' | 'ordering_method'>

const TEXT_LABELS: Record<TextKey | 'ordering_method', string> = {
  label: 'Account label',
  account_number: 'Account number',
  ordering_method: 'Ordering method',
  ordering_email: 'Ordering email',
  ordering_url: 'Portal URL',
  ship_from_address: 'Ship-from address',
  freight_terms: 'Freight terms',
  min_order_amount: 'Min order',
  notes: 'Account notes',
}

function fromAccount(a: SupplierAccount): Fields {
  return {
    label: a.label ?? '',
    account_number: a.account_number ?? '',
    ordering_method: a.ordering_method ?? '',
    ordering_email: a.ordering_email ?? '',
    ordering_url: a.ordering_url ?? '',
    ship_from_address: a.ship_from_address ?? '',
    freight_terms: a.freight_terms ?? '',
    min_order_amount: a.min_order_amount != null ? String(a.min_order_amount) : '',
    notes: a.notes ?? '',
    is_active: a.is_active,
    is_primary: a.is_primary,
  }
}

const input = 'w-full px-2.5 py-1.5 border rounded-md text-sm bg-white dark:bg-gray-900 dark:text-white dark:border-gray-700 focus:ring-1 focus:ring-blue-500 outline-none'

export default function AccountFormModal({ partyId, partyName, accountId, hasActivePrimary = true, onClose, onSaved }: Props) {
  const editing = !!accountId
  const [original, setOriginal] = useState<SupplierAccount | null>(null)
  const [f, setF] = useState<Fields | null>(editing ? null : {
    label: '', account_number: '', ordering_method: '', ordering_email: '', ordering_url: '',
    ship_from_address: '', freight_terms: '', min_order_amount: '', notes: '',
    is_active: true, is_primary: !hasActivePrimary,
  })
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // The profile doesn't carry every account field (ship-from address), so an
  // edit starts from the full account record.
  useEffect(() => {
    if (!accountId) return
    fetchSupplierDetail(partyId)
      .then(d => {
        const a = d.accounts.find(x => x.id === accountId)
        if (!a) { setLoadError('This account no longer exists.'); return }
        setOriginal(a)
        setF(fromAccount(a))
      })
      .catch(e => setLoadError(errorText(e)))
  }, [partyId, accountId])

  const set = (patch: Partial<Fields>) => setF(prev => (prev ? { ...prev, ...patch } : prev))

  const save = async () => {
    if (!f) return
    if (!f.label.trim()) { setError('An account label is required.'); return }
    const min = f.min_order_amount.trim()
    if (min !== '' && Number.isNaN(Number(min))) { setError('Min order must be a number.'); return }
    setBusy(true)
    setError(null)
    try {
      if (!editing) {
        await createSupplierAccount(partyId, {
          label: f.label.trim(),
          account_number: f.account_number.trim() || undefined,
          ordering_method: f.ordering_method || undefined,
          ordering_email: f.ordering_email.trim() || undefined,
          ordering_url: f.ordering_url.trim() || undefined,
          ship_from_address: f.ship_from_address.trim() || undefined,
          freight_terms: f.freight_terms.trim() || undefined,
          min_order_amount: min !== '' ? Number(min) : undefined,
          notes: f.notes.trim() || undefined,
          is_primary: f.is_primary,
        })
      } else if (original) {
        const before = fromAccount(original)
        const body: SupplierAccountUpdate = {}
        const cleared: string[] = []
        const textKeys: TextKey[] = ['label', 'account_number', 'ordering_email', 'ordering_url', 'ship_from_address', 'freight_terms', 'notes']
        for (const k of textKeys) {
          const now = f[k].trim()
          if (now === before[k].trim()) continue
          if (now === '') cleared.push(TEXT_LABELS[k])
          else (body as Record<string, unknown>)[k] = now
        }
        if (f.ordering_method !== before.ordering_method) {
          if (f.ordering_method === '') cleared.push(TEXT_LABELS.ordering_method)
          else body.ordering_method = f.ordering_method
        }
        if (min !== before.min_order_amount.trim()) {
          if (min === '') cleared.push(TEXT_LABELS.min_order_amount)
          else body.min_order_amount = Number(min)
        }
        if (cleared.length > 0) {
          setError(`${cleared.join(', ')} can’t be emptied from the dashboard yet: the server keeps the old value. Put a value back, or leave it as it was.`)
          setBusy(false)
          return
        }
        if (f.is_active !== before.is_active) body.is_active = f.is_active
        if (Object.keys(body).length > 0) await updateSupplierAccount(original.id, body)
      }
      onSaved()
      onClose()
    } catch (e) {
      setError(errorText(e, 'Save failed'))
    } finally {
      setBusy(false)
    }
  }

  const footer = ({ requestClose }: { requestClose: () => void }) => (
    <div className="flex justify-end gap-2">
      <button type="button" onClick={requestClose} className="px-4 py-2 rounded-md text-sm font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800">
        Cancel
      </button>
      <button type="button" onClick={save} disabled={busy || !f}
        className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-sm font-semibold">
        {busy ? 'Saving…' : editing ? 'Save account' : 'Add account'}
      </button>
    </div>
  )

  return (
    <ModalShell title={editing ? 'Edit account' : 'Add account'} subtitle={partyName} size="md"
      onClose={onClose} dismissible={!busy} footer={footer}>
      {loadError && <p className="text-sm text-red-600 dark:text-red-400">{loadError}</p>}
      {!loadError && !f && <p className="text-sm text-gray-500">Loading account…</p>}
      {f && (
        <div className="space-y-4 text-sm">
          {editing && original && !original.is_active && (
            <div className="px-3 py-2 rounded-md border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 text-amber-900 dark:text-amber-100">
              {f.is_active
                ? 'This account is inactive. It will be reactivated when you save.'
                : 'This account is inactive: titles can’t be ordered through it.'}
            </div>
          )}

          {editing && (
            <ActiveSwitch value={f.is_active} onChange={v => set({ is_active: v })}
              hint={original?.is_active && !f.is_active ? 'Titles on this account stop being orderable when you save.' : null} />
          )}

          <Field label="Account label" id="acc-label">
            <input id="acc-label" className={input} value={f.label} onChange={e => set({ label: e.target.value })} placeholder={`${partyName} — main account`} />
          </Field>
          <Field label="Account number" id="acc-number">
            <input id="acc-number" className={input} value={f.account_number} onChange={e => set({ account_number: e.target.value })} />
          </Field>
          <Field label="Ordering method" id="acc-method">
            <select id="acc-method" className={input} value={f.ordering_method} onChange={e => set({ ordering_method: e.target.value as OrderingMethod | '' })}>
              <option value="">— select —</option>
              {(Object.entries(ORDERING_METHOD_LABELS) as [OrderingMethod, string][]).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          {(f.ordering_method === 'email' || f.ordering_method === '' || f.ordering_email !== '') && (
            <Field label="Ordering email" id="acc-email">
              <input id="acc-email" type="email" className={input} value={f.ordering_email} onChange={e => set({ ordering_email: e.target.value })} />
            </Field>
          )}
          {(f.ordering_method === 'web_portal' || f.ordering_url !== '') && (
            <Field label="Portal URL" id="acc-url">
              <input id="acc-url" className={input} value={f.ordering_url} onChange={e => set({ ordering_url: e.target.value })} />
            </Field>
          )}
          <Field label="Ship-from address" id="acc-ship">
            <input id="acc-ship" className={input} value={f.ship_from_address} onChange={e => set({ ship_from_address: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Freight terms" id="acc-freight">
              <input id="acc-freight" className={input} value={f.freight_terms} onChange={e => set({ freight_terms: e.target.value })} />
            </Field>
            <Field label="Min order ($)" id="acc-min">
              <input id="acc-min" type="number" min={0} step={0.01} className={input} value={f.min_order_amount} onChange={e => set({ min_order_amount: e.target.value })} />
            </Field>
          </div>
          <Field label="Account notes" id="acc-notes">
            <textarea id="acc-notes" rows={3} className={`${input} resize-none`} value={f.notes} onChange={e => set({ notes: e.target.value })} />
          </Field>

          {!editing && (
            <label className="flex items-start gap-2 text-sm text-gray-700 dark:text-gray-200">
              <input type="checkbox" className="mt-0.5" checked={f.is_primary} onChange={e => set({ is_primary: e.target.checked })} />
              <span>
                Make this the primary account
                <span className="block text-[11px] text-gray-400 dark:text-gray-500">POs go to the primary account unless another is chosen.</span>
              </span>
            </label>
          )}

          {error && (
            <p role="alert" className="px-3 py-2 rounded-md border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 text-red-800 dark:text-red-200">{error}</p>
          )}
        </div>
      )}
    </ModalShell>
  )
}

function Field({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">{label}</label>
      {children}
    </div>
  )
}

/** The account's Active switch; shared with SupplierForm's account section. */
export function ActiveSwitch({ value, onChange, hint }: { value: boolean; onChange: (v: boolean) => void; hint?: string | null }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div>
        <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">{value ? 'Active' : 'Inactive'}</p>
        <p className="text-[11px] text-gray-500 dark:text-gray-400">
          {value ? 'Titles on this account can be ordered.' : 'Titles on this account can’t be ordered.'}
        </p>
        {hint && <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-0.5">{hint}</p>}
      </div>
      <button type="button" role="switch" aria-checked={value} aria-label="Account active"
        onClick={() => onChange(!value)}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${value ? 'bg-blue-600' : 'bg-gray-300 dark:bg-gray-600'}`}>
        <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${value ? 'translate-x-6' : 'translate-x-1'}`} />
      </button>
    </div>
  )
}
