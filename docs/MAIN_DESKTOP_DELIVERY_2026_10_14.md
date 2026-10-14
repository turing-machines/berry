# Completed main desktop delivery

The completed platform implementation is now installed and running in `C:\Berry`.
This closes the earlier integration report's explicit installation gap. The work
does not publish Cloud or include unfinished transcript/feed and website changes.

## Exact versions

- Product qualification: source `e49764d2`, capture `4975c4e8`.
- Final actual desktop rebuild: source `e6243a3c`; installer recovery repair is
  included in source. The rebuilt distribution is byte-identical to the qualified
  product: `sha256:58f28ab602d5f42331e7cfd403585bc07137b0b5e25a7b9c314de073f863e618`.
- Installed and running: that same artifact, verified after the last restart;
  shell PID 31472. Source integration and subsequent evidence-only commits are
  recorded in `artifacts/complete-main-delivery-2026-10-14/verified.json`.
- Predecessor: `d75b530f`, including the intervening completed storage/Reset fixes.
  There are 189 changed manifest entries. Two retired source examples disappear:
  `bundles/text/report.ts` and `bundles/text/word-count.ts`. User data is outside
  the distribution. No accepted History value is removed.

## Upgrade contracts

The installed predecessor used different Tool names and component descriptors.
A binary-only replacement would leave its preparations unavailable. Public
reviewed component selections now replace the exact descriptors while retaining
configuration, dependencies and enabled state. The retained assembly's catalog
can be explicitly selected through MachineConfiguration, independently of grants.
The original assembly declaration remains immutable in History.

New preparations translate the existing grants to canonical owners; no Target
alias, legacy dispatcher or second permission store is introduced. The former
combined `inspect_agent` access follows the package/preparation/execution owners;
directory inspection accompanies the existing directory-retention authority.
Duplicate old spellings collapse to one permission. The five selected preparations
retain 116/108/28/13/13 permissions, respectively. Configuration and public package
identity remain those of the user's existing selections.

Explicit code source handoff supports a reviewed fresh initial input without
replaying the predecessor's effects. Model continuation retains its prior context.
Both existing Claude conversations retain their original Berry instance and native
session association; the new code receives the exact original session handle.
Input, reset intent and the chosen preparation are bound to the same review.

Preparations must follow activation of the final host permission ceiling.
Communication contracts capture that ceiling. An initially premature preparation
was rejected after restart; the failed segments remain recorded. Repreparing the
same source against the applied ceiling restored the same three instances, which
are available and idle after another restart. The packaged regression now proves
both the premature-preparation refusal and the successful ordered transition.

The installer also recovers committed WAL left by forced shutdown. Only the
verified candidate's ordinary FileStore opens and closes the database under its
existing writer exclusion. The subsequent compatibility reader remains read-only
and holds its fence throughout replacement. No component, program, Reset or
History append runs during storage recovery.

## Acceptance evidence

- Both typechecks and the 592-file architecture check pass.
- 34 scoped qualification tests, 58 ACP regression tests and three installer
  tests pass. The installer test uses a real child writer that exits without
  closing its committed WAL, then checks the retained generation and data.
- Four actual packaged Windows cases pass: predecessor transition, Gen UI actions,
  permissions, and the expanded transition across host-ceiling activation.
- Actual Grok cases pass for MCP Tasks receipt completion and static/process/API
  site authoring with browser use and restart. Suppliers in the MCP case are
  controlled. Their combined estimated model cost is USD 0.109806; no outstanding,
  unknown or unpriced charge remains in those isolated trials. Production Usage
  is exactly unchanged; no synthetic production prompt was submitted.
- History revision 29656 through 29723 preserves the complete original prefix and
  all 1,027 original values in generation 28999. Three public instance identities,
  native associations, models, limits and credential custody bytes remain exact.
- All three conversation permission settings report `applied`. Existing chats
  expose shared Tool categories. Higgsfield activation reports `ready`; no real
  media-generation quality or provider availability probe is claimed.
- Integration retains 41 observed concurrent files byte-for-byte and combines the
  independent ACP source edits with the owned resume change. Unfinished work is
  retained outside this frozen desktop.

Evidence: `qualification-4/`, `ceiling-transition/`, `preservation.json`,
`readiness.json`, `native-restarted.json`, `final-build.log`, installer receipts,
and `main-integration.json` under
`artifacts/complete-main-delivery-2026-10-14/`.

The original missing-catalog fixture, isolated installation timeout, icon-tool
process failure, missing browser, WAL refusal and premature preparations remain
in the same evidence directory. No clean full-platform, native-process stability,
universal model-quality or remote Cloud rollout claim is made.

## Measured overhead

The qualified rebuild took 69 seconds; the final actual rebuild produced the same
artifact. Canonical native installation verified in 4.8 seconds and replaced in
5.8 seconds. Later restart-only deliveries changed zero files. Linking immutable
cache files reduced the isolated full installation from about 247 to 68 seconds;
replacement of the already staged isolated installation took about 167 ms.
Preparing a new Windows cache entry still took 205 seconds in this cohort and
remains a measured bottleneck. This delivery does not claim that cost is solved.
