
# Web and search components

Terminology alignment: 2026-10-05; see [Platform terminology](../../docs/TERMINOLOGY.md).
The SearchResource migration in Gate 1C is a partial, unverified working draft.
Earlier web witnesses below do not certify that new ownership boundary.

`serper.search`, `web.fetch` and `web.preview` are ordinary granted Tools.
They return values; Control owns call admission, recording and recovery. They do
not write directly to Memory, change an agent's context or introduce a scheduler.
The assistant, task worker and Agent Builder declare these dependencies explicitly.

## Retained downloads

`berry/web@3` supplies fetch, preview and the independently granted `web.download`
Tool through one component. Superseded component subclasses and distribution
entries are removed. Saved configuration and preparation grants still require
ordinary explicit selection, including after Reset.

The caller supplies a direct public URL and filename. PublicHttp owns anonymous
GET, address pinning and redirect checks. One 120-second allowance bounds the
complete body (at most 256 MiB, including decoded content); this finite profile
buffers the bounded response before retaining chunks. It adds no credentials,
cookies, upload endpoint or provider operation. A successful result contains an
ordinary Content file reference, byte count, MIME metadata and digest. MIME
metadata is not proof that the bytes decode or meet the creative brief.

Scoped State stores only the original request digest and successful file result.
Recovery returns that result after restart or lost State acknowledgement, without
network IO. A failed anonymous GET may be retried by Control within its original
allowance. An expired URL, failed download or cancellation cannot submit another
generation. Existing `files.read`/`files.export` grants own later file access.

`tests/web-download.test.ts` covers complete retained bytes, lost acknowledgement,
restart, changed operands, refusal, cancellation and exact predecessor Targets.
`tests/resource-call-journey.test.ts` runs Native → Control → configured MCP →
public download → Content and reopens the original result on an isolated machine.
Its provider and model decisions are controlled; it does not qualify a real
vendor account, live generation or media quality.

## Boundaries

`web.upload` is an independently granted operation of the same Web component.
It sends one retained file (at most 100 MiB) to an explicit public HTTPS URL with
its original MIME type. The complete bounded source buffer is checked against
the retained digest before dispatch. No cookie, authorization header, shell,
provider name or redirect forwarding is involved. This supports presigned upload
URLs whose supplying component owns authorization and confirmation.

Scoped State claims the original operation before native HTTP dispatch. Control
may recover a failure before dispatch; a lost response after dispatch remains
unknown and is never automatically sent again. Recovery of a confirmed result
returns its original status, digest and ETag without network IO. The destination
query and response body are not included in that receipt. Source read authority,
the upload grant and the caller's permission to share the file all remain required.

`tests/web-upload.test.ts` checks retained bytes, cancellation, competing claims,
lost State acknowledgements, inert reopening, pre-dispatch retries, uncertain
effects, DNS restrictions and actual HTTP redirect refusal.

`PublicHttp` owns anonymous public HTTP transport. Each DNS answer and redirect
is checked, and the chosen address is pinned for the connection. URLs require
HTTP(S), standard ports and no credentials. Local/private/reserved addresses,
HTTPS downgrades and more than five redirects are refused. The browser and
explicit process capabilities remain the paths for local services and interaction.
No cookie jar, environment proxy, JavaScript execution or hidden retry is used.
One 30-second allowance covers DNS, redirects and the entire body, further bounded
by the accepted call's cancellation/deadline. Both compressed and decoded bytes
are bounded at 1 MiB; incomplete or oversized bodies are errors, never downloads.

HTML uses `html-to-text` and `htmlparser2`, with no active content execution.
Links resolve against the final URL; data/blob/script URLs cannot flood model
context. The readable text view is capped at 24,000 characters, with explicit
`truncated` and original text `characters`. This is a presentation of a fetched
page, not a full DOM, model summary or a classifier input compression mechanism.
Fetch is read-only; `to` and workspace version operands are rejected before HTTP
dispatch. Retain complete response bytes with `web.download`, then use the granted
`files.export` operation to publish them into the workspace. That file owner
checks size, digest and the expected destination version before replacement.
`format: media` returns native media parts; binary without it returns metadata.
HEAD does not consume or save a body. There is no PDF/document parsing claim.

SearchComponent activates configured search access. The Gate 1C draft moves the
semantic search contract to `machine/search.ts` and concrete requests/lifetime to
SerperSearch or DuckDuckGoSearch in `search.ts`; the ordinary Tool projects that
same owner. SerperComponent is the shipped installation; WebComponent independently
owns fetch and preview. PublicHttp is a transport collaborator, not another
installed component or a mandatory Resource. Serper settings select a machine
secret reference authorized for `search:<instance ID>`, independent of the selected
custody vendor. Initial
`SERPER_API_KEY` values are imported once by production host setup. A missing
credential reports failure before dispatch and never selects another vendor. The
Gate 1C draft captures the credential revision on resource activation and checks
it on dispatch; account continuity after a rotation is not thereby established.
DuckDuckGoComponent is an explicitly installable distribution alternative.
Its challenges or unexpected HTML are errors, not successful empty searches.
Search snippets are discovery evidence; fetch sources to verify claims. Serper's
credential goes only to its pinned HTTPS endpoint with redirects disabled. Raw
provider errors and request-header values are never returned as diagnostics.

Preview metadata supports Open Graph, Twitter metadata, title/description, JSON
oEmbed HTML-link discovery and YouTube's known oEmbed endpoint. Only title, author
and thumbnail metadata are used. Provider HTML never executes. Thumbnail bytes
must have a supported raster signature and are returned as native media, never a
third-party client URL. A failed optional thumbnail leaves useful metadata intact.
`web.preview` returns content; UI publication remains `machine.ui.publish`/installed renderers.
This does not add automatic chat link cards or load third-party URLs merely because
they appear in a conversation.

Read-only fetches/previews can be re-observed by the Tool recovery hook after an
interrupted call. A fresh observation can differ from the lost response. Terminal
results are never fetched again. Downloads and possibly billable searches have no
automatic recovery replay. Upload uncertainty remains recorded; it never becomes an automatic resend. There is no remote cloud adapter or legacy secret interpolation.
Authenticated arbitrary web requests require a future scoped credential boundary;
model arguments never receive raw request-header credentials in this implementation.

## Evidence and dependencies

The Node HTTP client is used to pin DNS while preserving TLS hostname validation;
ordinary fetch redirect handling alone does not establish that boundary.
The HTML libraries replace parser/rendering code, not machine contracts. Serper's
public website and organization did not publish a maintained TypeScript SDK in
the sources inspected on 2026-10-01; its small HTTP adapter shares this transport.
This absence is scoped to the inspected sources, not a claim about every SDK.

- [Node HTTP](https://nodejs.org/api/http.html)
- [html-to-text](https://github.com/html-to-text/node-html-to-text)
- [DuckDuckGo non-JavaScript search](https://duckduckgo.com/duckduckgo-help-pages/features/non-javascript)
- [Serper](https://serper.dev/), [provider organization](https://github.com/Serper-API)
- [Open Graph](https://ogp.me/), [oEmbed discovery](https://oembed.com/#section4)

Controlled tests: `node scripts/test.ts tests/web.test.ts`. They cover redirects,
DNS pinning, cancellation, body limits, parsing, credential isolation, downloads,
ordinary native grants and SQLite reopening. Real network witness:

```sh
npm run eval -- run evals/scenarios/web-adapters.ts --resource eval-laptop
```

The witness creates an isolated machine/workspace, uses the ordinary owner API,
retains full History and consumes one configured search request. It does not
establish model research quality or universal website availability.

The Web v1 ownership migration preserves the exact search provider recorded in
selected agent preparations. A retained DuckDuckGo binding initializes an explicit
DuckDuckGo installation and disables the Serper default; it never guesses from
the presence of a credential. Existing search selections remain authoritative.
Changing the provider is a resource change: accepted agents retain their exact
bindings and report `serper.search` as unavailable until those bindings are restored
or an explicitly prepared replacement is selected.
