# Desktop completion gate

Follow the mandatory desktop completion rule in the repository root AGENTS.md.
Changes to the shared client, UI kit, assets or desktop host require rebuilding
the actual desktop distribution from the final sources and checking that package
before the task is complete. A web export or passing tests alone is insufficient.
If the task makes the installed app ready for the user, verify delivery and the
running artifact as well. See ../docs/CLIENTS.md, Mandatory desktop completion gate.
