# Platform corrections after the presentation trajectories

Date: 2026-10-01.

This change keeps the development composition unchanged. Application design,
review evidence selection and truthful completion remain a separate builder
design task. Classification admission still preserves complete input and refuses
indivisible input that exceeds the chosen model's supported capacity.

| Observed boundary | Correction | Witness |
| --- | --- | --- |
| A native browser dock can become blank while guest DOM automation still works. | Same-document shell navigation preserves the native mount. A replacement document invalidates it. | Independent Windows guest fixture: actual window pixels fail before the fix and pass afterward, without focusing the user's window. |
| Appearance messages target an iframe before its destination has loaded. | The shared SiteView sends appearance after load and subsequent appearance changes. A changed URL has its own document lifecycle. | Ordinary exported-client service journey, including console diagnostics and reload. |
| Ten retained services share the same display name; the evaluator cannot choose a button. | Service cards expose their existing exact resource ID; the journey selects that identity. Names remain presentation labels. | One active and nine stopped services with the same name through Resources. |
| A capacity overflow occurs after HTTP 200, appearing as a terminated connection. | History measures the pinned closure using indexed canonical sizes before streaming begins. | Exact UTF-8 size boundary, no payload reads on refusal, complete HTTP error, concurrent append isolation. |
| A complete history exceeds the old evidence budget and a whole JSON string's practical limits. | One incremental canonical bundle decoder; read-only disk-backed BundleStore; declared evidence and grading allowances. | Full closed evaluation history exported and reopened under a 512 MiB JS heap limit. |
| A benchmark observation wrapper replaces the transport Request, and cancellation can detach after garbage collection. | Inspect a copy, then forward the original transport arguments unchanged. No SDK override or new timeout policy. | Forced-GC subprocess confirms deadline cancellation reaches the mock transport and exits without an outstanding SDK timer. |

The scale witness retained 1,367,374,663 bundle bytes, 4,093 commits and 716 calls.
The final commit and full commit count matched after read-only reopening.
Reopening and checking took about 130 seconds on two CPU cores; total process
peak RSS was 573,500 KiB. This is bounded payload memory, not constant memory:
graph metadata, individual values and commit envelopes still consume memory.
Private evidence: `/tmp/berry-platform-history-scale/report.json`. Raw bundles
contain complete model exchanges and are not publication artifacts.

Validation completed on 2026-10-01:

- `npm run check`: 914 tests passed, including architecture and type checks.
- `npm run desktop:build -- win32 x64`: completed.
- `npm run test:web:ui`: passed with ten identically named services and no
  renderer console errors.
- The independent Windows BrowserHost witness passed against the built
  `resources/app.asar/browser.mjs`, including actual dock pixels after in-page
  navigation. Its profile and browser were isolated from the user's machine.
  The desktop manifest identity was
  `a69e6f964350f7f0d19b500a23f59092265d50aea84b629cba54cdcfef763235`.
- Differential delivery to `C:\Berry` updated 18 distribution files; their
  destination hashes matched the build manifest. Delivery followed a read-only
  check showing two idle instances and no pending calls. User data was preserved
  and was not used as a test fixture.

The native dock regression is independently reproduced; it is not proof that
every blank iframe in the manual Slidecraft trace had this same cause.

The seven observed compaction calls were one progressing pass: two text fragments
and five media fragments. They were not a non-progress loop. No compaction
threshold, lossless classifier input contract or accepted continuation was
changed in this refactor.

These witnesses do not establish a successful AI presentation application. The
manual trace lacks a visual check of the final revision; the independent product
journey previously stopped on ambiguous resource selection. Both development
reviews exceeded the classifier's admitted capacity. A new complete product
evaluation remains necessary after the builder's evidence/review flow is designed.
