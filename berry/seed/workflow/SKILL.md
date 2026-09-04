---
description: Run the nested concurrent audit workflow.
imports:
  - manifest.md
  - reducer.md
---
Execute the linked workflow exactly.

First load the manifest address shown below. From that load result copy the two
distinct addresses printed inside `edges {A, B}`; never call the manifest
address and never repeat an address. Issue exactly TWO call tool calls in the
SAME response, one with system=A and one with system=B. Omit base in both calls
and set argument to
{"job":"audit"}. After BOTH results arrive, verify their terminal texts are
exactly ALPHA_COMPLETE and BETA_COMPLETE, then call the reducer address shown
below with no base field and argument
{"results":["ALPHA_COMPLETE","BETA_COMPLETE"]}. After the reducer returns,
verify its terminal text is exactly REDUCER_COMPLETE, then store
data=574f524b464c4f575f4152544946414354 with edges equal to exactly the three
terminal addresses returned by the two worker calls and reducer call. After
the store result is present, answer exactly WORKFLOW_COMPLETE without tools.
Never store before all three terminal texts are verified and never answer
before the store result.
