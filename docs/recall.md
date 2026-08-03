# Recall — the Associative Memory Floor

*The first floor above the frozen line ([concept](concept.md) §1–§11,
[block.md](block.md)). Status: BUILT (indexer/ + seed instrument; default cards: TEI or trigram × flat sidecar). Nothing here touches `src/` at all:
the floor is a PROJECTION beside the tape plus an INSTRUMENT in the seed —
the tape stays the only memory; the index is a derived view of it.*

## 1. The need

The tape remembers everything and recalls only by ADDRESS: a name someone
thought to bind, a hash someone kept, a key someone set. Finding by
CONTENT — "what did we decide about the token?" — is prospective naming or
a linear excavation (`sys_read` with depth, page by page). The lower
floors of the memory hierarchy (persistence, addressing, prefix caching)
are solved below the frozen line; associativity is the unfilled upper
floor. This floor fills it without touching the line.

## 2. The shape: a projection and an instrument

Two pieces, each already lawful:

**The indexer is a projection process** — kin to the DISPLAY, not to a
device. Concept §7: *output is reading* — the world watches the tape. The
indexer is one more watcher: a standalone service beside the port (a
sibling of `app/`) that tails `tape.jsonl` and its blobs straight from
disk (the container format is append-only JSONL — an outside reader needs
no hook), replays blocks through the core's own readers (`spoken`,
`quoteText` — exactly as the display client imports them), embeds text,
keeps a sidecar index, and answers queries over localhost HTTP.

**The recall tool is an ordinary instrument** — seed content, like `bash`
and `read_file`: `recall.py` (`#!python3`, querying `$RECALL_URL`) plus a
`.json` interface beside it. This is the very pattern the machine uses to
build its own tools (a script reading its config from the environment —
the serper precedent); recall simply ships in the stock. No indexer
running — the tool faults, honestly, and the model sees it.

```
                         the projection plane (§7: output is reading)
tape.jsonl + blobs ──tail──► indexer service ──► [ embedder × store ]
        ▲                        ▲ localhost HTTP     (vendor internals)
        │                        │
model ── tool call: recall(q) ── recall.py ($RECALL_URL)   (seed instrument)
```

## 3. What touches what

| Layer | Change |
|---|---|
| **Core** | **None.** |
| **Adapters / wiring / port** | **None.** The indexer reads the tape file the way any external observer may; the tool runs on the shell like any instrument. |
| **Seed** | `tools/recall.py` + `tools/recall.json` — an instrument beside `bash`. |
| **Beside the repo's port** | `indexer/` — the projection service: tail, replay through core readers, embed, store, serve. Started by the operator or dev tooling, independent of the machine's restarts. |

Not a device: the peripheral bus is the classical computer's hardware —
the clock, the voice, the shell. An index is not hardware the classical
computer has; it is derived state OF the tape, and it enters the world the
way every projection does — by reading.

## 4. The dialect (the service's edge)

`GET /search?q=…&k=8&by=…&before=…` → JSON hits; the instrument renders
them as a PAGE OF ADDRESSES with glimpses:

```
[<hash>] <type> by <author> #<position> (0.87) — the first ~200 chars…
```

The result is a computed report, not a quote (the same class as a read's
page): **recall returns addresses; the tape returns content.** The model
follows with `sys_read` on the hits it trusts — "the tape carries
addresses; projections carry content" holds through this floor unchanged.
`GET /health` states index coverage (blocks seen / indexed) so the tool
can say how fresh its answer is.

## 5. The index law

- **A projection, never a source.** Rebuildable from the tape by a
  mechanical procedure that exists in code (re-tail from zero). Deleting
  the sidecar loses nothing but time.
- **What is indexed:** the SPOKEN text of conversation-shaped blocks and
  the decoded text of data blobs — read through the same readers every
  projection runs, so the index cannot develop its own opinion of the
  tape. Long texts chunk (~1.5k chars). Plumbing — call sites, arg
  echoes, systool acks — is skipped by the indexer's own tuning, not law.
- **Keys are content addresses.** `block hash + chunk ordinal` — upsert
  idempotent by construction; a hit always names a block the tape speaks.
- **Redaction inherited.** The indexer reads tape text that already
  passed the boundary redactor; its sidecar lives beside the tape in the
  same trust domain — local derived state (block.md §7), never part of
  the interchange artifact.
- **Best-effort, honestly.** Recall owes no deliveries and holds no
  register: a miss during backfill degrades quality, never loses an act.
  The tape's guarantees are not extended to the index; `/health` states
  the coverage instead.

## 6. Vendor axes — the expansion cards

The card slot is the SERVICE, behind one HTTP dialect. Inside it, two
independent axes: the **embedder** (TEI on `$EMBED_URL`, an API) and the
**store** (a flat float32 sidecar with brute-force cosine — honest to
~10⁵ chunks and dependency-free; sqlite-vec; Qdrant; pgvector). The
default card is the cheapest pair that runs on the box already. Swapping
vendors is swapping the service's internals — the machine's seed, tape
and law never notice. The seam stays at the whole-card level until a
third concrete implementation begs a finer split (the rule of three).

## 7. Fences (what this floor does NOT do)

- **No auto-injection into the window.** Relevance-shaped windows, floor
  suggestions, pinned pages are LATER floors — policies that may *call*
  recall; this floor only answers questions.
- **No re-ranking model in the service.** A model reranks by reading the
  hits — composition above, never electronics inside.
- **No cross-tape federation.** One tape, one index.
- **No new block types, cells, systools, ports, or devices.** Nothing
  below the projection plane grows.

## 8. Extension points (named, not built)

A scribe consulting recall before compacting; a `view/floor` suggester; a
surface-visible search box driving the same instrument; an eval measuring
recall quality the way tg-bridge measures the machine's laws.
