# Preorder Import

**Preorders → Import** (`/preorders/import`, admin and editor). Upload a CSV of ISBNs, edit the results, create Shopify drafts. The service side, the product standard and the duplicate rules are in **`edelweiss-service/docs/preorder-import.md`**, which is authoritative. Tracked as EDL-011 in kal-ops.

| File | What |
|---|---|
| `components/preorder-import/PreorderImport.tsx` | The page: upload, progress, table, create |
| `components/preorder-import/ImportRowModal.tsx` | One title: images, description, preview, collections, SKU, language |
| `components/preorder-import/importRows.ts` | CSV parsing, merging lookups, required fields. Pure functions. |
| `components/preorder-import/suggestVendor.ts` | Vendor suggestion from catalogue titles with the same ISBN prefix |
| `hooks/useVendorCodes.ts` | Vendor codes from supply-chain-service. Also used by `ProductWizard`. |
| `api/preorderImportApi.ts` | The edelweiss-service calls |

- **Edits are saved in this browser only** (localStorage `preorder-import-v1`). They survive a refresh but don't follow staff to another computer.
- **Lookup results never overwrite a row that already has values.**
- **The preview comes from the service**, built by the code that writes to Shopify. Don't rebuild the copy here.
- **Interior images are off by default.** The switch covers the whole list; single images are switched off in the title's details.
- **Vendor suggestions are guesses.** Amber means the neighbours disagree or are too few, or the code isn't in Suppliers. Neither blocks creating.
