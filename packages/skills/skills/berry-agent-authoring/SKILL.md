---
name: berry-agent-authoring
description: Write, run and evaluate Berry agents. Load when authoring a package, connecting routines and tools, or debugging a session.
---

# Author a Berry agent

Start with the input and result the user needs. In a new directory, run `berry init` and edit the generated `agent.md`. In an existing package, read `berry.json` to find the selected routine. Use `berry run . --input VALUE` to exercise the result.

Load a companion with `skill_read` and its topic name when the task needs more detail.

- [native-authoring](references/native-authoring.md) covers package layout and routine targets.
- [patterns-and-examples](references/patterns-and-examples.md) covers branching, interactive input and agent evaluations.
- [standard-tools-and-grants](references/standard-tools-and-grants.md) covers tool selection and deployment.
- [troubleshooting](references/troubleshooting.md) covers missing bindings and uncertain outcomes.
