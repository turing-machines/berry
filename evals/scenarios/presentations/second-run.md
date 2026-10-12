# Interrupted presentation trial: native download dialogs

Date: 2026-10-01. Scenario version 2. Trial:
`6f0e0dbf-bb3d-405a-ba3c-355c43098103`.

The developer authored Slide Studio and exercised its editor through ordinary
browser Tools. The user reported a native Save As dialog over their work and a
Windows "Location is not available" error in screenshot
`Screenshot 2026-10-01 142259.png`. The dialog's blob URL and missing Desktop path
belonged to this isolated trial. Only its owned evaluator was interrupted;
its Windows Job stopped the test descendants. The user machine was untouched.

The sealed report records an interruption after 840,905 ms, not a successful
development or application evaluation. Forced interruption left the normal
History capture unavailable. A subsequent read-only recovery from the closed
trial SQLite journal retained its complete closure separately without starting
a Machine, rewriting evidence, or replaying effects.

## Root cause and repair

The private guest browser had no download owner. `connectOverCDP` used
`noDefaults: true`, which leaves downloads at the browser default. The restricted
BrowserHost relay also lacked the browser-level download protocol. Electron
therefore opened Save As; Windows tried a nonexistent Desktop directory under
the isolated profile. These are two visible effects of the same unowned download.

BrowserHost now implements the narrowly scoped guest download protocol through
Electron DownloadItem: synchronous destination assignment, unique transfer
names, start/progress/completion events and cancellation on driver disconnect.
Page-suggested names never select storage paths. The backend uses ordinary
Playwright attachment, which retains the native viewport while enabling managed
downloads. MCP saves and reports the result through its existing browser tools.
No new agent Tool, application-specific export bypass or native-dialog clicking
was introduced.

The evaluator's independent application context also enables `acceptDownloads`.
An observer fixing downloads in its own context cannot establish correctness of
the machine's separate browser session. Both paths have independent witnesses.

## Full retained trajectory

The recovered journal contains 207 calls: 198 completed, three refused/failed and
six unfinished at interruption. The unfinished calls include the development
parents and an inspection in progress. They are not six independently diagnosed
crashes. This run had not reached the independent Jev review.

| Observation | Assessment |
| --- | --- |
| `computer.edit_text` could not find an exact fragment | The file guard correctly refused a nonexistent match. A later corrected edit completed; do not weaken version/fragment checks. |
| `machine.service.start` received an unprepared composition root | Admission correctly required an exact prepared root. The developer subsequently prepared and started it. Build and accepted preparation must remain distinct. |
| `browser.click` used a stale snapshot reference | The Tool refused before clicking a different element and returned the current snapshot. This is recoverable interaction evidence, not permission to guess a target. |
| Export opened native dialogs | Product browser ownership defect, fixed at the Electron/CDP boundary above. Successful click admission never proved that bytes had downloaded. |

## Verification

`clients/app/scripts/browser-downloads.mjs` uses an isolated native Windows host,
the ordinary Browser adapter and no second Playwright observer. HTTP attachments,
blob exports, duplicate suggested filenames and reconnect pass with unchanged
native window/focus state. The controlled download-owner test covers cancellation,
foreign-context refusal and absence of stale events after reconnect.

The ordinary Windows desktop smoke journey also downloads and verifies exact
HTTP/blob bytes from an iframe, then checks messaging and independent windows.
Its initial grader incorrectly counted the HTTP attachment's navigation
`net::ERR_ABORTED` as a transport failure. The repaired grader retains that
diagnostic and permits only the single fixture URL after verifying the complete
download; unrelated failures still fail. A subsequent grader implementation typo
was corrected before the passing run. Failed reports remain unchanged.

Passing desktop trial on the final rebuilt distribution: `/tmp/berry-eval-HmckLi`.
Independent guest witness loading BrowserHost from that distribution's actual
`app.asar`: `%LOCALAPPDATA%\\Temp\\berry-browser-downloads-eOdR5w`. The common
check passed 903 tests; the owner regression also passed after final lifecycle
and interruption refinements. These checks close the download-dialog defect; they
do not establish successful presentation authoring or resolve the first run's
classification review capacity problem.

Interrupted evidence: `/tmp/berry-eval-13iIxd`; separate full forensic recovery:
`/tmp/berry-presentation-second-forensics`. Raw histories are private evidence,
not portable fixtures or publication material.
