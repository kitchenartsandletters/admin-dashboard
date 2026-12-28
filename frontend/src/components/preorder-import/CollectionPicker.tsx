// CollectionPicker.tsx
// Tick list of manual collections for one title or several. Staff curate these
// by hand, so nothing is ticked or suggested for them. Preorder is always added
// by the service.

import { useMemo, useState } from 'react'
import type { Collection } from '../../api/preorderImportApi'

interface Props {
  collections: Collection[]
  error: string | null
  /** The collection IDs of each title being edited. */
  picked: string[][]
  onToggle: (id: string, on: boolean) => void
}

export default function CollectionPicker({ collections, error, picked, onToggle }: Props) {
  const [filter, setFilter] = useState('')
  const count = (id: string) => picked.filter(ids => ids.includes(id)).length

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return collections.filter(c => !q || c.title.toLowerCase().includes(q) || picked.some(ids => ids.includes(c.id)))
  }, [collections, filter, picked])

  return (
    <div>
      <input value={filter} onChange={e => setFilter(e.target.value)}
             placeholder="Filter collections" aria-label="Filter collections"
             className="w-full px-3 py-2 border rounded text-sm bg-white dark:bg-gray-800 dark:border-gray-600
                        dark:text-white focus:ring-2 focus:ring-blue-500/20 outline-none" />
      <div className="mt-2 max-h-72 overflow-y-auto border rounded dark:border-gray-700 divide-y dark:divide-gray-800">
        <p className="px-3 py-1.5 text-sm text-gray-500">Preorder (always added)</p>
        {shown.map(c => {
          const n = count(c.id)
          const all = n > 0 && n === picked.length
          return (
            <label key={c.id} className="flex items-center gap-2 px-3 py-1.5 text-sm cursor-pointer">
              <input type="checkbox" checked={all} onChange={() => onToggle(c.id, !all)}
                     ref={el => { if (el) el.indeterminate = n > 0 && !all }} />
              {c.title}
              {n > 0 && !all && <span className="ml-auto text-xs text-gray-500">{n} of {picked.length} titles</span>}
            </label>
          )
        })}
      </div>
      {error && <p className="text-xs text-red-600 mt-1">Collections didn't load: {error}</p>}
    </div>
  )
}
