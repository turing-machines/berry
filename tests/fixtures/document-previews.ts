import {readFileSync} from 'node:fs'

// Authored fixtures: Chromium printed the PDF (pypdf encrypted its password
// variant); SheetJS wrote three real
// workbook containers. Assertions inspect content and controls, not mounting.
export const documentPreviews = Object.fromEntries(['pages.pdf', 'protected.pdf', 'inventory.xlsx', 'inventory.xls', 'inventory.ods']
  .map(name => [name, readFileSync(new URL('./documents/' + name, import.meta.url))]))
