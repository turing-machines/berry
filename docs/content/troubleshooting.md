---
title: Fix a failed run
description: Find out what happened and when it is safe to retry.
---

| What you see | What to do |
| --- | --- |
| Cannot connect | Run `berry runtime list`. For an SDK client, check the URL and credential. |
| Missing model | Run `berry runtime models`, choose the operation, then choose a model or connect a provider. |
| Missing tool | Check the routine's `tools`, the dependency or host binding and the grant on the selected runtime. |
| A language worker reports a permission error | Check the [runner limits](/routines#write-agent-logic-in-code) and use a granted Computer command when the task needs an OS process. [Sandboxes](/sandboxes) |
| The start reply was lost | Recover the receipt with the original `--request-id`, input, files and options. [Retry rules](/recovery) |
| The CLI printed an ID but no result | Check `berry session read SESSION_ID --json`. Background launches and `session start` return on acceptance. Use `--persist` at launch to retain the result. |
| A tool result is marked `partial` | Read the remaining pages with [`context_read`](/tools#call-context) using the call ID and byte offset. |
| A search page has no matches | For `files_search`, keep `query`, `mode` and `regex` unchanged, pass `next` as `cursor` until it is `null` and check `skipped`. For history search, check [coverage](/tools#history). |
| Wait timed out | Run `berry session read SESSION_ID`. Work can continue after the client stops waiting. |
| Waiting for input | Run `berry session input write SESSION_ID --input Hello`. |
| A call failed | Read the outcome with `berry session read SESSION_ID --json` and inspect `berry history entries SESSION_ID`. |

## Check source before running it

Run `berry check . --json` from the package directory. Check the manifest's `main` or `entries` target against the filename and exported function. Then run `berry run . --input ...` to exercise linking, grants and execution on the selected host. A successful archive check alone does not exercise the routine. [Manifest fields](/packages#read-a-manifest) · [Markdown frontmatter](/routines#frontmatter-fields)

## When an external action might already have happened

Use `berry history entries SESSION_ID` to find the original call and its receipt. Follow the [reconciliation steps for an unknown outcome](/recovery) before issuing another action.

When reporting a problem, include the original error, runtime, session ID and request ID. Keep credentials and private content out of the report. [Session recovery](/sessions#request-identity) · [HTTP API](/reference/http).
