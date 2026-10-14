# ACP conversations and shared presentation

The presentation contract is independent of the native harness. Assistant can
deliver a task to an ordinary Berry conversation backed by ACP. That instance
owns its native association, input, questions and continuation. Its output uses
the same messages, Content, ActivityReport and reading state as other agents.
The client has no Claude, Codex or ACP-specific conversation renderer.
Live and imported image, audio, embedded file and resource text messages share
`acpMessageContent`. Obtained bytes are validated and retained in ordinary
Content, and use the existing media players, galleries and file viewer. Resource
links remain observations; displaying output does not require an input attachment
grant or attest that the harness understood an attachment.

## Ownership

| Concern | Owner |
| --- | --- |
| Native connection, capability negotiation, original updates and exclusive session claim | ACP Resource |
| Discovery cursor and native pages | One initialized NativeSessionScan connection |
| Accepted work, calls, receipts and instance continuation | Control, History and Port |
| Exact imported observations and obtained media bytes | Immutable transcript and ordinary Content |
| Protocol patch reduction | ACPReports |
| Message, media, report and scroll presentation | Shared Conversation and Activity components |

`continue_session` composes exact `open_session` with ordinary
`machine.execution.send(instance:true)`. The returned input receipt establishes
acceptance; Assistant observes the selected instance to learn the outcome.
Calling its native prompt Tool from another instance is an ownership violation.

The user's original trace contained precisely that violation: Assistant opened
the selected conversation, then called its native Tool directly. The recorded
unknown result is retained unchanged. Future known local refusals before native
session dispatch are failed outcomes. Uncertain dispatched work remains unknown
and is never automatically replayed.

## Shared feed and Activity

The separate transcript widget and manual history buttons are removed. Imported
entries and live messages use the common feed, media and activity cards. Reading
uses bounded overlapping windows; native ordinals and exact message IDs preserve
identity. Equal text without an ID does not merge distinct messages. A saved
native bookmark retains its capture and ordinal independently of the Port cursor.
Initial hydration precedes list mounting, and scroll direction prevents prepend
corrections from immediately paging in the opposite direction. Late measured
movement during a reading gesture refreshes its actual bookmark; the final
scroll-settled observation retains the displayed offset. A later size measurement
also captures committed row geometry, even without another scroll event.

The Activity tab observes common reports from the complete original instance
chain and imported transcript chunks. It replaces only each source's own latest
report snapshot. Plans, native operations, diffs and host callbacks retain the
shared card format beside the ordinary admitted call tree. Opening or closing
Activity only reads or aborts observation. Reports remain advisory evidence;
they do not acquire Tool authority by resembling admitted operations.

The adapter can display only information supplied by the native protocol. An
absent event, counter, timestamp or capability is not invented. Original native
updates remain retained separately from bounded display summaries. Imported UI
and historic approvals remain inert. Later load evidence does not silently
replace the opening snapshot or claim that it represents current native storage.

## Capability and continuity contracts

Baseline live ACP sessions do not require optional list, load or resume support.
Restoration follows negotiated capabilities; losing a connection without a
restoration capability refuses continuation rather than substituting a session.
Every admitted use verifies the selected executable and host directories.
Native IDs and list cursors are opaque. Expired or foreign discovery cursors
cannot launch a replacement process or retire another valid scan.

A reviewed fresh source update can retain the original native association with
explicit resume metadata. This metadata is initialization state, never queued
user text. The regression verifies that only a subsequent explicit user message
produces a prompt on the original native session. This is not a machine Reset.

The implementation follows the pinned ACP v1 capability contracts:
[session setup](https://agentclientprotocol.com/protocol/v1/session-setup) and
[session listing](https://agentclientprotocol.com/protocol/v1/session-list).

## Qualification evidence

Evidence and separate source, build, installation and running identities belong
in `artifacts/acp-platform-2026-10-14/verified.json`. Original failed cohorts and
their exact receipts remain alongside successful qualifications.

The final product capture passes both typechecks, the 593-file architecture check
and all 214 selected checks in one cohort. The rebuilt final desktop is qualified
with the common conversation-feed, client-ux and desktop-smoke Windows cases.
The immediately preceding capture passes the native transcript, session selection,
ACP conversation and common feed cases; its bookmark check exposed a late size
measurement without a scroll event. The final change repairs that capture path.
The retained media cohort passes all six Windows cases in one run, covering
1,203 native messages, ordinary and native automatic paging and bookmarks, exact
selected-session continuation, shared media and Activity, permissions, generated
UI and restart. Earlier aggregate native SIGSEGVs, discovery failures, observer
and fixture failures remain recorded; their receipts are not replaced.
Real Codex and Claude inventory/load trials use native accounts without sending
prompts. Controlled peers establish protocol and client behavior, not universal
harness compatibility or model quality. Earlier native process crashes remain
textual evidence; no native-stability or full-platform pass is claimed.

The final rebuilt delivery subject is
`sha256:fcbe7eeeb8ee7d3aa4fb797829e20e15f9e45cc306498cc726ed68d5c3d48e80`,
from capture `0e1ba9a2cdf17a5ba30e9ac07151cd045edee56585cf5b5d49a7fb8b89d95e7b`.
The original public conversation description is retained so reviewed updates of
existing instances preserve their callable contract. The intermediate refusal
caused by changing that description remains evidence. Final installation,
running-process and preservation receipts are recorded separately in `verified.json`.
It retains the preceding combined `8ee5e070` application; five manifest entries
change and none are removed. The installation, running-process and original
History/permission/native-association preservation receipts are recorded separately
in the verification ledger.
