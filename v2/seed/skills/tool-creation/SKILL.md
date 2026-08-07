---
name: tool-creation
description: Create, register and verify reusable Berry user tools.
---

# Creating a user tool

"Create a tool" means install one binding under `tools/<name>`. Complete these
four phases in order.

Start with phase 1. Do not inspect credentials, network access, runtimes or the
workspace first. The direct verification in phase 3 tests the complete path;
diagnose only an observed failure.

## 1. Produce and name the implementation

Choose exactly one path. Once its `sys_ref` succeeds, phase 1 is complete;
never create or name a second copy of the same implementation.

Choose the path by the first act:

- Direct content is one output containing the complete implementation followed
  by bare `sys_ref`. If you are not emitting the complete implementation in
  that output, do not call bare `sys_ref`.
- A workspace implementation starts with `write_file`; do not call `sys_ref`
  until `import_file` has returned its block.

For a Computer implementation, prefer the workspace path unless the complete
program is already being emitted as assistant content.

### Direct content

Emit the complete implementation as your assistant content and call only:

```text
sys_ref(name: "code/<name>")
```

Omitting `at` pins the assistant block emitted in that same output. A Computer
implementation may be a raw shebang program or one Markdown-fenced shebang
program with surrounding explanation; ACI projects the program without
rewriting the stored block.

### Workspace file

Write or edit the complete implementation at a workspace-relative path, then
capture that exact revision:

```text
write_file(file: <path>, content: <complete implementation>)
import_file(file: <same path>)
sys_ref(name: "code/<name>", at: { block: <blob BlockId returned by import_file> })
```

`import_file` returns an immutable blob block, not a movable filesystem path.
Later edits do not change an installed revision. Load the file again and move
the Ref when installing an updated revision.

For a Computer implementation, Machine starts the program with no arguments
and writes the complete tool-call input object once to stdin as canonical JSON.
The program must parse that object directly, and its input schema must describe
that same object. Do not wrap the object in a JSON string field or expect argv.
File permissions are irrelevant after import; the shebang in the immutable
bytes selects Computer execution.

## 2. Bind

After `sys_ref` succeeds, call only:

```text
sys_bind(
  key: "tools/<name>",
  value: { description: <string>, input: <JSON Schema> },
  at: { ref: "code/<name>" }
)
```

The descriptor contains neither `name` nor `at`. Its schema must describe the
JSON object accepted by the implementation.

Each phase ends before the next one begins. Emit no call from a later phase in
the same output: a new Ref or tool binding becomes usable in the next Step.

## 3. Verify

After `sys_bind` succeeds, call the new `<name>` directly with representative
input. Never verify through `bash`, `sys_run` or `sys_exec`.

Do not make a separate credential, network or implementation preflight when
this direct call exercises the same path. Build first and verify once. Use
diagnostic tools only after a failed direct verification identifies a problem.

A Computer tool is verified only by process output and a clean exit. A fault,
cancellation, indeterminate result, missing exit or LLM-written substitute is
not verification. Correct the implementation and repeat from phase 1 after
failure.

## 4. Report

Only after successful direct verification may you say the tool is ready and
summarize its use. Ref and Binding success prove state changes, not execution.
Never print, embed or store credentials.
