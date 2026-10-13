# Feed continuity, dock and reset presentation

The client owns one presentation for an admitted feed entry. Adding a content
kind, acknowledging delivery, completing generation or reconnecting the same
verified conversation must not remove content already displayed by that entry.
History remains the authority; these are client presentation lifetimes, not a
second History or a permission cache.

- A stream and its completed record retain the first fragment's ID, timestamp
  and position. The preview uses the ordinary keyed message list.
- A submitted input retains its ID while the delivery receipt and History
  observation arrive. Publishing the receipt's admitted row and clearing the
  pending input are one snapshot update. Local timestamps do not enter the wire
  protocol.
- Reconnecting the same machine, generation and instance retains observed
  messages while catching up from the existing position. Reset or a different
  conversation still establishes a new presentation lifetime.
- Prose, attachments and inline UI occupy stable content slots. Prose does not
  wait for UI projection. A completed UI response retains its validated preview
  until the admitted renderer has loaded and measured; projection or renewal
  errors do not erase the last visible content.
- Superseding a publication makes its existing document inert in place. A new
  revision has its own entry. The old action bridge refuses effects; reloading
  reconstructs its inert captured snapshot. Presentation retention never widens
  authority. The existing renderer context also retires permission observation
  in the saved card, preserving its last text instead of appending a polling
  error. The acceptance case checks the same document and unchanged card text
  across two subsequent observation intervals.

This does not require an unbounded DOM. The existing measured history window and
bounded retained-row cache still own virtualization and scroll bookmarks. A
deliberate page change, closing a conversation or Reset may dispose its view.
The list's height callback never establishes a `scrollToIndex` target: retries
could reverse a later reading gesture. The retained precision-wheel failure
moved a message 280 pixels in the wrong direction. Size measurement remains with
Virtuoso, consistent with its [automatic resizing contract](https://virtuoso.dev/react-virtuoso/virtuoso/auto-resizing/).
For end-following, one coalesced frame reads the actual DOM end and rechecks
reading intent before moving. An idle attachment growing above the bookmark
uses one measured displacement, with scrolling and recent input excluded.
Removing all compensation exposed the separate 160-pixel idle reflow case;
both behaviors are independently asserted rather than trading one for the other.

`PanelHeader` is the shared owner of the close control inside auxiliary panels.
The workspace's existing panel selection remains the state owner; external
triggers only open a closed dock. Settings groups and details use one flowing
`Disclosure`, without nested scrolling. Accepted machine Reset replaces the
workspace with the strawberry logo, status and spinner; refusal restores the
workspace and its error. Only isolated evaluation machines are reset by tests.

The maintained selection is `evals/suites/reset-presentation.json`. It covers
mixed text/image/video/file/card streaming with every-frame DOM and visibility
observations, superseded-card identity and action refusal, dock entry points,
measured scrolling and bookmarks, and Reset cancellation/refusal/success. Actual
Windows packages and retained original failures are recorded in
`artifacts/reset-presentation-2026-10-13/`; controlled output establishes UI
mechanics, not live model quality. There is no full-platform regression claim.

The precision-wheel journey establishes its own native foreground window and
records a bounded animation-frame precondition before sending input. A retained
earlier run produced roughly one frame per second despite CDP reporting visible
and focused, then reached its original deadline. That is not a passing scroll
measurement or a proven host repair. The journey does not disable packaged
background throttling. Chromium documents that [Windows occlusion can throttle
foreground tabs](https://chromium.googlesource.com/chromium/src/+/master/docs/windows_native_window_occlusion_tracking.md);
renderer focus alone is therefore insufficient evidence of native rendering.

Delivery on 2026-10-13: captured production source `8875137c`
(`d864a77d8c6ef32a51b3299583e27146084e51136089594653ca723a57b0dd3b`)
passed both typechecks, the 580-file architecture check and 69 selected tests.
Its actual Windows artifact
`5f691af937c1c967cfcfb22412c145e79431d108814169deafa16cc98c5d0fea`
passed all six maintained packaged journeys across the recorded cohorts. The
subsequent changes only correct two evaluation fixtures; final fixture typecheck
passes and their production sources match the built source exactly.

That artifact is installed in `C:\Berry` and verified running with frontend
connection ready, main process 38992 and backend 19164. All 3,257 original History
values, six preparations, instances, executions, configuration, secret
observations and Usage are retained; revision advances from 27146 to 27147.
The current `show_ui` discovery descriptor references the new catalog; its schema,
237 other descriptors and all original captured catalogs remain intact. No source
selection, permission mutation, user Reset or paid model dispatch occurred.

Acceptance includes 384 precision-wheel samples with zero reversed movements,
and 492 mixed-content streaming frames with zero continuity violations. The UI
response uses one model call and no additional publication Tool call. Dock and
Reset screenshots were inspected. The two separate existing showcase windows
were not stopped.

Original failures remain recorded, including fixture errors, native build
SIGSEGV, incomplete catalog-retention refusal and the slow native-frame deadline.
Delivery first refused an updater inside the target installation, then met a
transient executable replacement lock after stopping the target. The same
canonical updater, run from the verified external Windows cache, repaired the
pending transfer under writer exclusion and launched with the normal Windows
user environment. The first post-launch observation preceded backend readiness;
the subsequent complete observation establishes preservation. No host instability
repair or full-platform regression is claimed. The aggregate receipt is
`artifacts/reset-presentation-2026-10-13/verified.json`.
