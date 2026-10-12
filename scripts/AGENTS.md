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

Follow the mandatory desktop completion rule in the repository root AGENTS.md.
Client-affecting changes require a final desktop rebuild, packaged verification
and, when delivery is in scope, verification of the installed/running artifact.
Keep the existing workload guard, manifest verification, user-state preservation
and writer exclusion. An older isolated candidate cannot qualify later sources.
See ../docs/CLIENTS.md, Mandatory desktop completion gate.
