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

# Desktop completion gate

Follow the mandatory desktop completion rule in the repository root AGENTS.md.
Changes to the shared client, UI kit, assets or desktop host require rebuilding
the actual desktop distribution from the final sources and checking that package
before the task is complete. A web export or passing tests alone is insufficient.
If the task makes the installed app ready for the user, verify delivery and the
running artifact as well. See ../docs/CLIENTS.md, Mandatory desktop completion gate.
