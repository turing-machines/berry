# Original MCP Tool names

MCP's `tools/list` response owns an operation's `name` and optional `title`.
Berry now copies that name into its Tool definition. MCP no longer manufactures
an independent `mcp_<hash>` name or validates selection through that alias.
The exact retained server/operation/catalog selection still owns dispatch and
grant checks; changed contracts refuse before effects.

All selected Tools use the shared provider projection. Its readable prefix comes
from the selected operation, while its discriminator identifies the exact Target
and invocation mode. This provider label is not an operation address or authority.
There is no second MCP-specific naming algorithm.

A completed Tool read retains its originally advertised callable label. Replay
uses that original receipt instead of recalculating a name under newer code.
Existing MCP definitions keep their original labels and exact selection; all
other definition fields must still match the captured upstream contract. No
History rewrite, legacy-name table, permission widening or operation substitution
is performed.

Activity receives the Tool's captured title through the shared observation
contract and displays `title`, falling back to `name`. This also makes older
MCP calls readable using the title they already recorded.

Verification uses `evals/suites/mcp-progress.json`: original upstream names and
schemas, original retained reads and actual calls after restart, distinct selected
operations, HTTP Activity, and packaged MCP/resource/ACP/permission journeys.
The permission journey checks an actual Activity row's visible title. Results,
source/build identities and original failed attempts are recorded separately in
`artifacts/mcp-tool-names-2026-10-13/`.
