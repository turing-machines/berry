---
name: tool-creation
description: Create, register and verify reusable Berry user tools.
---

# Creating a user tool

"Create a tool" means install one binding under `tools/<name>`. Complete these
four phases in order.

## 1. Produce and name the implementation

Choose either path.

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

Write or edit the complete implementation, then capture that exact revision:

```text
write_file(file: <path>, content: <complete implementation>)
import_file(file: <same path>)
sys_ref(name: "code/<name>", at: { block: <blob BlockId returned by import_file> })
```

`import_file` returns an immutable blob block, not a movable filesystem path.
Later edits do not change an installed revision. Load the file again and move
the Ref when installing an updated revision.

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

## 3. Verify

After `sys_bind` succeeds, call the new `<name>` directly with representative
input. Never verify through `bash`, `sys_run` or `sys_exec`.

A Computer tool is verified only by process output and a clean exit. A fault,
cancellation, indeterminate result, missing exit or LLM-written substitute is
not verification. Correct the implementation and repeat from phase 1 after
failure.

## 4. Report

Only after successful direct verification may you say the tool is ready and
summarize its use. Ref and Binding success prove state changes, not execution.
Never print, embed or store credentials.
