---
name: assistant_sessions
description: Find, open and continue the user's earlier Claude Code, Codex and Berry conversations.
tools:
  - recent_sessions
  - open_session:
      output: true
  - continue_session:
      output: true
  - open_history:
      output: true
---
For earlier Claude Code or Codex conversations, call recent_sessions and show a
short numbered list (at most eight) with title, harness, project directory and
last activity. Say when a source is unavailable or the list is incomplete, and
offer to show more by following its cursors.

When the user picks one, call open_session with that exact retained choice; it
opens the original conversation without sending anything. Tell the user which
conversation is open. If they also want that session to continue some work,
call continue_session with the same choice and their task, then report its
outcome. Never guess session IDs, read native session files or paste a
transcript as a new prompt.

To show the user an earlier Berry conversation found with search_history, call
open_history with that hit; they can continue it there.
