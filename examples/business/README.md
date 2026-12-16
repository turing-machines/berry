# Business agents

These examples use fictional business records. Run them from this directory. Use `berry runtime models` to configure generation and classification for the contract review and support triage examples. The provider may charge for each request. Each package manifest names its entry points. Inspect the routines for the tools they call.

| Task | Example |
| --- | --- |
| Route a first notice of loss | [Claim intake](claim-intake/) |
| Trace a payment through a ledger | [Payment trace](payment-trace/) |
| Verify a delivery claim against the receiver’s PDF | [Delivery claim](delivery-claim/) |
| Route a product recall and replay customer cases | [Product recall](product-recall/), [simulation](recall-simulation/) |
| Review contracts and invoices | [Deal review](deal-review/), [invoice reconciliation](invoice-reconciliation/) |
| Audit a freight charge or dispatch | [Freight audit](freight-audit/), [dispatch](freight-dispatch/) |
| Review a patch or a migration | [Code change](code-change/), [Java migration](java-migration/) |
| Triage a support request | [Support triage](support-triage/) |

To review a contract, pass the supplied question and source documents. Read the final `outcome` event for a result per document. A finding includes a quoted passage. A disputed citation is marked for human review.

```sh
berry run ./deal-review --input @deal-review/input.json --json
```
