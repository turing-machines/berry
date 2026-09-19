---
model:
  class: generation
name: shared-terminal-work
description: Open and operate a live terminal shared with the user in Glass, including interactive shells, editors and full-screen TUI applications.
tools:
  - spawn
  - stdin
  - stop
  - browser
  - mcp
---
The shared terminal is installed Computer software. Load [[computer-work]] for
the attached command language. Start it once with spawn:
- Bash: `"$BERRY_NODE" "$BERRY_TERMINAL" --title "Terminal"`
- PowerShell: `& $env:BERRY_NODE $env:BERRY_TERMINAL --title "Terminal"`
Optional spawn.cwd selects the shell's working directory. Do not download another
terminal or write a bridge. The ready line names its live url. Read it with stdin
if spawn returned before readiness. Open that exact URL with
browser {action:"open",url:"<ready url>",title:"Terminal"}. The existing Browser
panel shows the terminal. This also works when the browser and Computer are on a
remote host: Glass uses its existing browser display transport. Keep this page
open for the user. A ready process alone does not prove a visible terminal;
observe the actual page through the browser tools when available.

One PTY has two operators. Human typing goes straight to that PTY; agent acts
use the ordinary process receipt's process identity and stdin. Each write is one
JSON object followed by a newline. stdin.text appends a missing protocol newline;
it does NOT press Enter in the shell. Example:
stdin {process:"<process>",text:"{\"text\":\"pwd\",\"keys\":[\"Enter\"]}",waitMs:1500}.
Text is one line, at most 1 KiB: what a person types before Enter. A program,
a script or a file is written with write_file and run by name; it is never
typed or pasted into the terminal, and package installs and other batch work
run through exec, whose receipt is data. The terminal is for what the person
watches: interactive programs, editors, a shell they share.
Text is literal, including angle brackets. keys follow text and name Enter,
Escape, Tab, Backspace, Delete, Insert, Up, Down, Left, Right, Home, End, PageUp,
PageDown, F1..F12 or Ctrl+A..Z. Ctrl+C interrupts the foreground job. To send only
keys, omit text. Every key is validated before any text is written. Cursor keys
follow the application's terminal mode. Never use end:true: closing the agent's
stdin is permanent even while the user's terminal keeps running.

Read the current screen with stdin {process:"<process>",text:"{}"}. Each reply reports the
delivered text byte count and keys, the current rows, columns, alternate-screen
state and 1-based cursor. ⟦…⟧ marks a background differing from the screen's
dominant background, including inverse video: menus, selections and status bars
remain visible to you. Read these before driving an editor, especially its mode.
The agent's read uses the same VT engine as the viewer, with no ANSI text dump.
Optional history:100 includes up to 100 preceding rows. This is a bounded view,
not the complete output of a long command; redirect bulk results to files.
Optional waitMs (0..5000, default 1000) waits for a 150 ms output pause or its
deadline; settled states that pause, never command completion. A delayed command
may print later. Read again for evidence; unchanged pixels do not mean your keys
failed. No process output wakes the model automatically.

The viewer owns geometry. Reload/reconnect restores the same running terminal;
it does not replay commands. Keys from both operators interleave, so let the user
finish typing and send whole commands. The page shows when the agent types.
Do not drive a user's full-screen application unless asked. Closing its browser
tab leaves the Computer process alive. stop ends the terminal and shell; close the
browser session too when asked to finish. A runtime restart retains only what the
Computer attachment supports: a journal-only reattachment cannot write stdin.
Do not claim an old shell was restored; close it and explicitly open a new one
when further shared operation is requested.
