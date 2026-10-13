# New-machine configurations

These files describe initial machines, not packages:

- `assistant/machine.yaml`: the desktop's personal machine defaults.
- `hosted/machine.yaml`: the hosted machine's minimal defaults.
- `machine.yaml`: a model-free minimal machine.

The source is captured when a machine is created. Later user selections,
configuration and removals live in State; opening a newer distribution does not
reapply defaults or reinstall removed packages.

Each available package owns its own `package.yaml` beside its implementation.
[`distribution.yaml`](../distribution.yaml) lists only those manifest locations;
package names and versions come from the manifests. Example and evaluation
recipes live in [`examples/machines`](../examples/machines).

The source readers are [`machine-config.ts`](../composition/machine-config.ts)
and [`manifest.ts`](../composition/manifest.ts). `assembly.ts` builds and opens the
captured machine configuration. No installed-state file is generated from this
directory.

The assistant's `models.roles` is the source for model choices. Its optional
`models.account` lists the roles authorized for initial account setup; every
entry must also occur in `models.preference` and the machine permissions. A new
account-backed machine without a usable model waits before recording application
selections. First sign-in resolves those operations to the server's explicitly
preferred account profile revisions, then reopens the same local machine and
starts Home. Cloud publishes the same reviewed profiles used to compile hosted
machines; additional discovery profiles retain recovery access without becoming
defaults. Native provider choices and Cloud profile identities remain distinct.
Missing or ambiguous profiles do not acquire authority. Existing selections,
preparations, executions and changed permission ceilings prevent initialization;
later catalog refreshes do not change grants or reopen accepted work.
