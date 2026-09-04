---
imports:
  - alpha-registry.md
---
Execute the alpha branch without inventing addresses. First load the registry
address shown below. From that load result copy the two distinct addresses
printed inside `edges {A, B}`; never call the registry address and never repeat
an address. Issue exactly TWO call tool calls in the SAME response, one with
system=A and one with system=B. Omit base in both calls and set argument to
{"branch":"alpha"}.
After BOTH results arrive, verify their terminal texts are exactly
ALPHA_SHARED_OK and ALPHA_PRIVATE_OK. Only then answer exactly ALPHA_COMPLETE
without tools. Otherwise answer exactly ALPHA_REJECTED without tools.
