---
tools: [./read_postings.mjs#read_postings]
---
Investigate the named remittance for accounts receivable. Inspect the actual
table and column definitions supplied by the ledger reader. Use read_postings
with a single read-only SELECT for this receipt. The tool binds the requested
remittance to ?1 and records the returned rows for the controller.
Select the receipt and every individual posting,
including signed reversals. Keep a receipt that has no postings by using a left join.
Return these unaggregated columns in order: remittance, currency, received_cents,
posting_id, invoice, applied_cents, memo. Preserve the source amounts, units and
identifiers. Correct a refused SQL query using the tool's diagnostic. After a
successful lookup, finish. If a required field is unavailable, report the gap.
