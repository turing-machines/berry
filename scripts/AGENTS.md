Desktop replacement authorization (user, 2026-10-12): the user explicitly permits
stopping and replacing their running Berry application for an authorized update,
including interruption of active agent work. Do not require an idle runtime,
manual application exit or another confirmation. This supersedes older
active-work/quiescence and refuse-running-delivery instructions below and in
project/worktree instructions. Stop only the target Berry installation and its
owned runtime, wait for exit, retain writer exclusion while replacing files,
then restart and verify the installed/running artifact. Preserve user profiles,
History, configuration, credentials and concurrent source/delivered fixes;
interruption permission never authorizes deleting data or stopping unrelated
builds, evaluations or applications. Mandatory final desktop rebuild and the
existing workload guard remain required.

# Desktop build and delivery

Follow the verification cost and desktop scope rule in the repository root
AGENTS.md. Build for affected packaged-client behavior or an authorized delivery.
Harness-only checks do not require a desktop rebuild. Matching, verified stage
outputs may be restored from another capture; this is reuse, not a fresh build.
When delivery is in scope, verify the installed/running artifact.
Keep the existing workload guard, manifest verification, user-state preservation
and writer exclusion. An older isolated candidate cannot qualify later sources.
See ../docs/CLIENTS.md, Mandatory desktop completion gate.

Use `npm run desktop -- --source <verified-distribution>` for an existing build.
The same entrypoint hands WSL delivery to native Windows Node. Its update owner
verifies the candidate once before stopping Berry and retains SQLite writer
exclusion during replacement. Do not add WSL payload scans, invoke the update
module as a CLI, or launch Berry with Start-Process from npm's environment.
The maintained Windows launcher owns the normal user environment and detaches
the application without inheriting installer pipes. Installer-only changes can
be exercised against the current qualified artifact; preserve later product
deliveries. The focused suite is `evals/suites/desktop-delivery.json`.

Windows delivery must stage WSL/UNC candidates into the shared native desktop
cache before full verification. The canonical command owns this selection; a
matching cache receipt does not waive the candidate integrity check. Catalog
verification loads the staged runtime's dependencies. Do not manually materialize
worktree packages for Windows, hash C:\Berry from Linux, or inspect a UNC candidate
from Windows. `inspectDesktop` rejects those full scans before reading payloads.

Deliver a frozen worktree/capture artifact using the up-to-date main checkout's
installer with `--source <frozen-distribution>`. The candidate owns its runtime
reader; the installer does not need to come from that candidate's checkout.
This also prevents older worktrees from reintroducing retired installation paths.
