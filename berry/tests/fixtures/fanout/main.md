---
model:
  class: generation
name: main
description: Launch ten independent jobs on the same worker context and collect their results.
parameters:
  type: object
  required: [jobs]
  properties:
    jobs:
      type: array
      items:
        type: object
        required: [id, n]
        properties:
          id:
            type: string
          n:
            type: integer
        additionalProperties: false
  additionalProperties: false
tools: [worker]
---
Your argument.jobs contains ten different jobs. Dispatch all ten to the same
named worker tool in ONE assistant response: ten independent native tool calls,
each with the corresponding job's id and n. These calls execute concurrently in
separate frames. Do not await one job before dispatching another and do not
compute the worker results yourself.

After the complete batch returns, collect one correct result per job. Results
may arrive in any order; associate each result with its job by id. Each worker
returns {id, value}, where value is n squared. If a result needs inspection,
use load on its returned Address. Retry failed or incorrect jobs if necessary.

Finish with this object as your final message:
  {results: [the ten worker result references], total: sum of their values}

Use each exact visible sha256 result reference in results, so the final artifact
retains the worker values as edges. Inline {id, value} entries are also valid.
The order of results and the wording of your explanation are unrestricted.

Represent each result reference as an exact "sha256:..." string. load.from
takes that same reference literal.
