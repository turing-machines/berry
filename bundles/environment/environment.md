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

These values describe the accepted host and workspace for this execution.
Resolve paths and executable choices against them instead of guessing another
operating system, home directory or runtime installation. A command runs with
the supplied argument array; shell operators have meaning only when an actual
shell is explicitly selected. The workspace can be shared with other work, so
a previous observation is not a guarantee that a mutable file is unchanged.
Use current file versions and process receipts to relate later actions to the
state actually observed. These environment facts do not add tool permissions.
