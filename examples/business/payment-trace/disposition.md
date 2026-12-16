---
kind: classification
outputSchema:
  type: string
  oneOf:
    - {const: reconciled, description: A verified receipt is fully allocated after reversals.}
    - {const: unapplied_cash, description: A verified receipt has a positive unallocated balance.}
    - {const: investigate, description: The receipt is missing or its amount and allocations cannot be reconciled.}
---
Route this remittance using the net balance and posting memos. A recorded
bank return, pending recall or ownership dispute takes precedence over a zero
balance and requires investigation. An ordinary posted allocation reversal
with a positive cash remainder goes to the unapplied cash queue.
