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

Delivery on 2026-10-13 is complete. Main includes the fix through `47622b14`
and remote main contains that merge. The actual installed runtime includes its
intervening service release; the same MCP and Activity fix was applied to that
qualified source, preserving its existing shared provider projection. Frozen
delivery source `6870e5472a806760ef70918899144120bc9cd23515edb4fd187160965b3ae288`
at `786ac8a4` passed both typechecks, the 578-file architecture check, 122 selected
tests and all four packaged Windows journeys. Rebuilt desktop
`edf01578dbda7645ce8910ae4f312d79500183b4f3e7cb01cf6b3600dc03a031` is installed
and verified running; exactly eight distribution files changed.

Read-only observations of the real profile confirm all six retained MCP calls
now expose their original readable titles. History remains at revision 27146:
all 3,257 values, six preparations, 238 Targets, configuration, secret observations,
instance selection and Usage remain unchanged. MCP session and Windows audio
observation identities refresh on restart. No preparation update, grant change,
History rewrite or paid inference was performed.

The main-source cohort also passed its 122 tests and rebuilt the desktop; its
resumed MCP journey passed, but a separate resource-discovery OAuth browser
navigation case failed. That failure and earlier setup/thermal interruptions are
retained. The delivered source passed all four journeys; no full-platform pass
is claimed. Exact source, built, installed and running identities, original
incidents and preservation results are in
`artifacts/mcp-tool-names-2026-10-13/verified.json`.
