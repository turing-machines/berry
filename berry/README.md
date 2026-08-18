# Berry Reference Implementation

A from-scratch reference implementation of the Berry-1 canonical language
machine, written against `ARCHITECTURE.md` (First Draft, normative). The
document defines the machine; the code witnesses it.

## Layout

- `ARCHITECTURE.md` — the canon: five organs, four corrections, the laws,
  the contract (§11), conformance (§12)
- `tape/` — addresses and the one serializer; the append-only tape (memory
  and file); the record format with its laws (exposure, the one parent rule)
- `machine/` — the fold (head state derived from the tape), the compiler
  (microcode), the trap table (instructions), the machine (commit gate,
  step, loop)
- `model/` — the compute organ interface, a scripted model for witnesses,
  the model catalog reader, and the model abstraction layer (a catalog name
  becomes a seated compute organ)
- `adapters/` — dialect adapters (§4): vendor spellings die here; the trap
  table projects as wire tools; `openai-chat` covers every OpenAI-compatible
  endpoint (OpenAI, OpenRouter, …)
- `catalog/` — the model catalog: providers and model entries in YAML; keys
  stay in the environment variables the catalog names
- `world/` — ports: the world writing onto the tape
- `tests/` — conformance: the §12 witnesses plus every law pinned during
  hardening, and the adapter witnesses (no network — a fake wire)

## Conformance

```sh
npx tsc -p tsconfig.json                      # types are part of the laws
npx tsx --test tests/conformance.test.ts tests/adapter.test.ts   # 36 witnesses
```

## Live

```sh
npx tsx live.ts <catalog-model> "<prompt>"    # one real model, one settled trace
```

Keys come from the environment (a repo-root `.env` is read as a fallback,
never printed). The trap loop and multi-head boot run against real models —
one shared finite control, many heads over one tape.

## Status

Freeze candidate. Compressed to bedrock and hardened across nine audit
passes; every invariant that survived is pinned by a witness — an audit
pass that finds nothing is the freeze signal, and the ninth found nothing.
