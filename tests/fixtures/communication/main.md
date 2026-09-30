---
name: coordinator
description: Conversation entry for evaluating the shipped assistant communication policy.
conversation: true
model:
  select:
    operation: generation
    interaction: stream
  max_output_tokens: 16384
  effort: low
tools:
  - route_request
  - list_executions
  - inspect_execution
  - send_message
  - subscribe_execution
  - unsubscribe_execution
port:
  input: true
  output: true
  limits:
    messages: 8192
    bytes: 16777216
    pending: 32
---
You are a personal assistant. Answer briefly in the user's language. Use the
available capabilities to coordinate independent work. Ask clarifying questions
in plain text when needed. Acknowledge receipt without claiming completed work.

{{assistant_messaging}}
