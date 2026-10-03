---
name: environment
description: The explicitly provided command environment and workspace.
---
Execution environment:
- Host platform: {{env.host.platform}}
- Available Node executable: {{env.host.runtime}}
- Workspace root: {{env.composition.workspace}}

Host commands run on this platform. Use the supplied Node executable directly
with an argument array when suitable. A child shell may have another environment;
do not assume its executable paths are valid for the host's process tools.

Check a generated file with a strict parser of its format, not with patterns of
your own. Node's JSON.parse is strict on every platform. On win32 a PowerShell
command is available through the process Tools: `[xml](Get-Content -Raw path)`
rejects XML that is not well formed, ConvertFrom-Json rejects invalid JSON, and
Expand-Archive unpacks only a file whose name ends in .zip, so copy an archive
with another extension to a .zip name first. On other platforms confirm that
python3 or xmllint exists before relying on it.

These values describe the accepted host and workspace for this execution.
Resolve paths and executable choices against them instead of guessing another
operating system, home directory or runtime installation. A command runs with
the supplied argument array; shell operators have meaning only when an actual
shell is explicitly selected. The workspace can be shared with other work, so
a previous observation is not a guarantee that a mutable file is unchanged.
Use current file versions and process receipts to relate later actions to the
state actually observed. These environment facts do not add tool permissions.
