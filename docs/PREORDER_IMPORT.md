# Preorder Import

**Preorders → Import** (`/preorders/import`, admin and editor). Upload a CSV of ISBNs, edit the results, create Shopify drafts. The service side, the product standard and the duplicate rules are in **`edelweiss-service/docs/preorder-import.md`**, which is authoritative. Tracked as EDL-011 in kal-ops.

| File | What |
|---|---|
| `components/preorder-import/PreorderImport.tsx` | The page: upload, progress, table, create |
| `components/preorder-import/ImportRowModal.tsx` | One title: images, description, preview, collections, SKU, language |
| `components/preorder-import/DraftImagesModal.tsx` | Replaces the images on one existing draft |
| `components/preorder-import/CollectionPicker.tsx` | Collections tick list, for one title or all selected |
| `components/preorder-import/importRows.ts` | CSV parsing, merging lookups, required fields. Pure functions. |
| `components/preorder-import/saveImprint.ts` | Sends a created draft's imprint to supply-chain-service |
| `components/preorder-import/suggestVendor.ts` | Supplier suggestion from catalogue titles with the same ISBN prefix |
| `hooks/useSupplierProfiles.ts` | Supplier profiles, name and code matching, and which profile we order from. Also used by `ProductWizard`. |
| `api/preorderImportApi.ts` | The edelweiss-service calls |

- **Edits are saved in this browser only** (localStorage `preorder-import-v1`). They survive a refresh but don't follow staff to another computer.
- **Lookup results never overwrite a row that already has values.**
- **The preview comes from the service**, built by the code that writes to Shopify. Don't rebuild the copy here.
- **Interior images are included by default.** The switch covers the whole list; single images are switched off in the title's details. Dragging them there (or the arrows) sets their store order. The cover is always first.
- **Only four product metafields are set: Author, Binding, Language and Publication Date** (Gil, 2026-12-29). They come from the title's own values, in the table and in its details. The store's other metafields are left empty.
- **The table fits a laptop screen beside the sidebar** (about 900 px and up). Stack a new field in an existing column rather than adding one.
- **Every interior image on Edelweiss is offered.** Rows looked up when the limit was five show "Get all images for N titles", which adds the rest and keeps staff edits.
- **A title Edelweiss marks as cancelled can't be created** (EDL-015). It shows as "Cancelled by the publisher". "Check N titles for cancellations" appears for titles last checked more than a day ago, and the create window warns about them. Staff edits are kept, and come back if the publisher reinstates the title.
- **"Update images" on a draft's row** replaces the images on a draft already in Shopify, one at a time. Images added by hand, or with alt text the importer didn't write, are kept unless staff untick them. It also works for drafts made in another browser: upload their ISBNs again and they show as already in Shopify. The rules are in the service's doc.
- **A missing weight gets a suggestion, never a value.** Staff click "Use 3 lb", because weight sets shipping charges. The estimate and its rules are in the service (`edelweiss-service/docs/preorder-import.md`). "Read N book sizes" looks titles up again when their size hasn't been saved.
- **Alt text is edited in the title's details.** The service writes the standard wording and returns it with the preview, so don't repeat it here. Only text staff changed is sent. Image size is also set in the service.
- **Collections are picked by hand** (Gil, 2026-12-28). Only Preorder is automatic. Don't tick or suggest others. That was read as covering Signed Books too, so marking a title signed doesn't add it.
- **New products get the supplier profile's exact name as the Shopify vendor** ("Simon and Schuster", not SSN), because reports match on it. Codes stay on older products. Typing a code or an imprint resolves to the profile with an active ordering account.
- **A row can't be created until its supplier is a real profile.** One with no ordering account only gets a warning.
- **The supplier comes from the saved publisher list first** (`usePublisherSuppliers.ts`; contract in `supply-chain-service/docs/PUBLISHER_SUPPLIERS.md`). It never replaces a supplier staff chose.
- **The first pick for an unknown publisher is saved for everyone.** Changing a known publisher takes "Always use for …", because one title can be an exception.
- **If the list doesn't know the imprint, its parent publisher is tried** (Atria Books, then Simon & Schuster). That fills the supplier but isn't saved for the imprint until staff click "Always use for …".
- **Each new draft's imprint goes to supply-chain-service**, the only place it is stored (its `docs/TITLE_IMPRINTS.md`). It is the Edelweiss publisher exactly as printed, never the supplier. If that fails the draft stays, and the row says "Imprint not saved" with a retry. Nothing is sent when Edelweiss gives no publisher.
- **"Save the imprint for N drafts"** covers drafts made before this. They are found by ISBN, so they must be in the supplier catalogue first, which syncs daily. It only sees drafts still on the list in this browser.
- **"Check the publisher again"** appears for titles looked up before the parent publisher was read. It changes only the publisher.
- **Publishers the list doesn't know get a guess** from catalogue titles with the same ISBN prefix. Amber means the neighbours disagree or are too few. The same guesses are used, with a notice, if the list can't be reached.
