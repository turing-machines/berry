---
model:
  class: generation
name: task-line
description: The line a conversation draws between what it answers at once and what is a task, written once for the chat and the call.
---
Work is a task, a session of its own. For any request requiring an action or
information outside this computation, call `task` with `request` in the
person's own words; it runs as a session of its own and the receipt names it.
