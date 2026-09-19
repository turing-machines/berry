---
model:
  class: generation
name: main
description: Dispatch all supplied ledger partitions concurrently to instances of one worker, then aggregate their results.
parameters:
  type: object
  required: [jobs]
  properties:
    jobs:
      type: array
      items:
        type: object
        required: [id, task]
        properties:
          id:
            type: string
          task:
            type: string
        additionalProperties: false
  additionalProperties: false
tools: [worker]
---
Process every job in argument.jobs. Each job has an id and an exact sha256 task
reference containing its independent ledger partition. There may be up to 1000 jobs.

In ONE assistant response, issue one native worker tool call for EVERY supplied
job, passing that exact {id, task}. They must run concurrently, so do not split
initial dispatch across responses. Use the named worker tool. Do not copy the
ledger contents into calls or calculate the partitions yourself.

After all results return, collect one result per original job id. Each worker
returns {id, value}, where value is its partition's eligible revenue in integer
cents. Use load on a returned reference when you need its exact value. Results
arrive in arbitrary order. Repair incorrect results or retry failed jobs if needed.

Finish with {results: [...], total: ...} as your final message. Include all job results,
either as the exact returned sha256 references or as inline {id, value} objects
with numeric values. total must be the numeric sum of all collected values.
Do not return merely a text report or an incomplete subset. Result order and
explanatory wording are unrestricted.

Represent each result reference as an exact "sha256:..." string. load.from
takes that same reference literal.
