# Shared operations

Import concrete modules from this directory. Each operation has one owner;
retired paths have no forwarding exports. Utilities never import Memory,
Processor, Machine, World, adapters, server, indexer, or clients. Machine laws
and application policy stay in those layers.

| Module | Responsibility |
|---|---|
| `parse-json.cjs` | Parse valid JSON unchanged; repair syntax through pinned jsonrepair on failure. |
| `json.ts` | JSON value guards, RFC 8785 serialization, immutable canonical decoding. |
| `bytes.ts`, `hex.ts` | Byte equality and canonical lowercase hexadecimal. |
| `base64.ts` | Portable encoding and canonical decoding; works on byte views. |
| `utf8.ts` | UTF-8 encoding and decoding; strict by default, explicit replacement mode. |
| `media.ts`, `url.cjs` | MIME validation/extensions, data URLs, absolute HTTP(S) URLs. |
| `objects.ts`, `collections.ts` | Object projection and occurrence counts. |
| `text.ts` | UTF-16 lexical ordering and bounded Levenshtein distance. |
| `html.ts`, `vector.ts` | HTML escaping, vector normalization, and dot products. |
| `errors.cjs`, `observation.ts` | Error messages and isolation of observer exceptions. |
| `http.ts` | Read an explicitly supplied Response under a byte limit. |
| `env.ts`, `cli.ts`, `log.ts` | Host configuration, command-line arguments, and structured logging. |

The last three modules use Node host capabilities and are not imported by the
machine core or browser. The other modules have no ambient I/O. The `.cjs`
modules are shared directly by ESM, Metro, and Electron's CommonJS main process;
their `.d.cts` files supply TypeScript signatures. Desktop packaging copies the
same CJS sources into `app.asar` instead of maintaining another implementation.

Repair does not infer intended values or authorize an operation. Canonical
decoding compares re-encoded bytes with the observed bytes and still rejects
repairable but noncanonical data. Reference visibility and argument contracts
are checked by their domain owners after parsing.

`scripts/arch-check.ts` enforces utility dependency direction, core import
grants, retired paths, and shared JSON parsing. Reuse an existing operation
before adding another local implementation. Native parsers in tests remain
independent oracles for generated JSON.
