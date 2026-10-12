# Plate

A food diary built as an ordinary Berry composition. The packaged HTML interface
calls `diary`; its deterministic code reads and updates machine State. Only
`add_photo` calls the separate `estimate_food` model routine. The conversational
`calorie_tracker` entry uses the same diary operations.

Features include photo uploads, approximate calories and macros, manual entries,
editing, deletion, daily totals, an optional user-chosen target, a seven-day chart
and JSON export. Viewing and editing the diary require no model inference.

The tested vision connection is `openrouter-minimax-m3`; the conversational entry
selects a compatible streaming model. On the tested desktop it binds to
`openrouter-deepseek-v4.1-flash-stream`. An observed DeepSeek image request was
rejected by its serving provider, so photo estimation uses the separately tested
MiniMax connection instead of silently assuming descriptor compatibility proves
successful inference.

Build and run through the common machine API:

```sh
node clients/cli/main.ts build examples/calorie-diary/package.yaml /tmp/plate.bundle
node clients/cli/main.ts admit /tmp/plate.bundle
node clients/cli/main.ts prepare <content-root> --permissions '["machine.state.read","machine.state.write","openrouter-deepseek-v4.1-flash-stream","openrouter-minimax-m3"]'
node clients/cli/main.ts select plate 0 <prepared-root>
```

Use the observed selection version instead of `0` when replacing an existing
selection. Open **Agents → Open Plate · Food diary**. Its web interface opens
in the auxiliary dock beside the conversation, with a draggable splitter.
**Interface** reopens the dock after closing it. Narrow screens show one region
at a time; closing the interface reveals the conversation and its retained draft.
All metadata and interface text are English.

The application stores bounded records under `plate.diary.v1.personal` in the
granted shared State namespace. Edits compare the observed version; photo retries
deduplicate by entry ID. Photos are reduced before inference to fit the current
64 KiB UI action boundary and are not stored in the diary. Machine history still
records accepted model inputs. The separate `test` space is available to explicit
routine invocations; the UI always uses the personal space.

Current limits: 800 diary records, 128 action admissions per publication,
and five minutes per action. Reopening the same publication does not renew its
allowance. After exhaustion, an authorized owner must explicitly renew actions
or launch a new publication with a new request ID. Data survives publication changes.
Photo estimates are editable approximations; the app does not prescribe a target.

Run the actual browser journey in an isolated ordinary machine:

```sh
node --env-file=.env examples/calorie-diary/check.ts /path/to/food.jpg
```

This uses a live paid model request when a photograph is supplied. It checks
manual CRUD, conflicts, invalid dates, reload persistence, photo → model → State
→ UI, invalid uploads, export and narrow layouts. It writes screenshots and a
report under the printed temporary directory and never changes the user's diary.
