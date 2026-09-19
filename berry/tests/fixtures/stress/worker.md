---
model:
  class: generation
name: worker
description: Load one ledger partition, filter eligible rows, and compute its revenue in integer cents.
parameters:
  type: object
  required: [id, task]
  properties:
    id:
      type: string
    task:
      type: string
  additionalProperties: false
tools: []
---
Handle only your invocation argument {id, task}. Use load with from equal to
the exact task reference to read the ledger's {records: [...]} object.

A row contributes only when state is "paid" AND quantity is greater than zero.
Its contribution is quantity multiplied by unitCents. Ignore void rows and
rows with zero or negative quantity. Sum eligible contributions in integer cents;
do not convert to currency units or round. Check your multiplication and sum.

Finish with {id: the original job id, value: the numeric sum} as your final message.
Include the same id and sum in a short accompanying explanation. Do not invoke
other workers and do not substitute the task Address for your return value.
