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
