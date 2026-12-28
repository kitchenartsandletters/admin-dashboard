// saveImprint.ts
// Sends a created draft's imprint to supply-chain-service, the only place it is
// stored (its docs/TITLE_IMPRINTS.md).

import { lookupProductByISBN, saveTitleImprint } from '../../api/supplyChainApi'
import { fetchPublisher } from '../../api/preorderImportApi'
import type { ImportRow } from './importRows'

/** Returns what to change on the row. Throws if the imprint wasn't saved. */
export async function saveImprint(row: ImportRow): Promise<Partial<ImportRow>> {
  const created = { ...row.created!, imprintError: null }
  // Drafts made before the ID was kept are found by ISBN once the catalogue has them.
  const id = created.inventoryItemId
    ?? (await lookupProductByISBN(row.isbn13)).find(p => p.isbn === row.isbn13)?.inventory_item_id
  if (!id) throw new Error("this draft isn't in the supplier catalogue yet. Try again tomorrow")

  let { publisher, parentPublisher } = row
  // Looked up before the scraper could read this title's publisher.
  if (!publisher && parentPublisher == null) ({ publisher, parentPublisher } = await fetchPublisher(row.isbn13))
  if (!publisher) return { publisher, parentPublisher, created }

  await saveTitleImprint(id, { imprint: publisher, isbn: row.isbn13, parent_publisher: parentPublisher || undefined })
  return { publisher, parentPublisher, created: { ...created, inventoryItemId: id, imprintSaved: true } }
}
