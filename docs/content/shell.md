---
updated: "2026-12-17"
title: Berry Shell
description: Two-pane terminal workbench for chats, files, terminals, packages and runtime settings.
---

In an interactive terminal, run `berry` in your project to open **Berry Shell**. From a Berry repository checkout, `npm run cli` starts the same Shell against an isolated per-checkout development profile. With no generation model configured on a local runtime, Shell opens **Providers** so you can [connect your own key or subscription](/quickstart#connect-your-model). An installed Shell also checks for updates and finishes any pending compatible update before opening.

Berry Shell (`cli/shell/`) is the CLI’s terminal workbench, separate from the coding agent. The CLI owns the two-pane layout and the operator connection, so browsing workspace files, managing runtime settings, providers, models, secrets and packages, inspecting or controlling sessions, and attaching live terminals work without starting an agent session.

The default coding agent is **Berry Code** (`berry.code`, in `agents/code/`). Shell opens a **New chat** pane on the left and **Sessions** on the right. Sending a message deploys `berry.code` on the local runtime if needed and starts a persistent `berry.code` session; CLI updates also sync the bundled `berry.code` deployment automatically unless you deployed a custom version or rolled back. Idle sessions adopt compatible package updates on their next message. Launch any other installed package from **Packages** or reopen any run from **Sessions**. You can also run Berry Code outside Shell with `berry run berry.code` (interactive or one-shot with `--input "…"`) or through the [SDK](/sdk).

Type `/` in the composer to browse the command menu, and type any part of a name to narrow it. Select `/runtime` for runtime settings or `/help` for a quick hint.

## Navigate and resume

Use `/sessions`, `/files`, `/packages`, `/chat` or `/terminal` to open a panel (`/files` and `/terminal` require a local host). Use `/stop SESSION` or `/stop all` to stop active sessions. In split view, opening an already visible panel focuses it. When the chat fills the terminal or the opposite pane holds a chat or terminal, the new panel opens over the calling chat.

During an agent reply, the first `Esc` (or `Ctrl+C`) interrupts the active turn. Otherwise `Esc` dismisses menus, steps back within a screen and, at a pane’s root, opens **Choose panel** over that pane. `Enter` selects a screen and `Esc` dismisses the popup.

`/new` opens a fresh chat pane and starts a persistent `berry.code` session immediately without restarting Shell. `/quit`, `Alt+Q` or `Ctrl+]` exits Shell. On a local runtime, Shell saves its workbench layout independently in `shell.sqlite` — including pane routes, focus, theme, `berry.code` model and effort preferences, chat drafts, expanded tool blocks and scroll positions — separate from individual agent sessions. Use `berry session open SESSION_ID` to reopen a retained session outside Shell.

The bottom compositor bar is clickable and maps to keyboard shortcuts:

- `Ctrl+F1` shows or hides the left pane, and `Ctrl+F2` the right.
- `Ctrl+P`, `Alt+Z` or `/zoom` toggles the opposite pane.
- `Tab`, `Alt+Left`, `Alt+Right` or `/focus` switches focus between open panes.
- `Ctrl+O` hides the panels to open the workspace terminal behind them; press `Ctrl+O` again to restore the same layout.
- `Alt+T` opens a terminal, `Alt+S` opens Sessions, and `Alt+Q` or `Ctrl+]` exits Shell.

Hidden chats, file selections and terminal processes stay open. Inside list panels (**Files**, **Sessions**, **Packages**, **Runtime**), use `Ins` or `Space` to mark items for batch actions, `F3` to view or inspect, `F5` to send a file preview or session reference to the opposite chat (or open in the opposite pane), `F6` to stop selected session(s), `F7` for package deployment history, `F8` to delete or remove with confirmation, `Ctrl+Q` to toggle live quick-view preview in the opposite pane, and `Ctrl+R` to refresh.

Scroll up with a touchpad, wheel or `Page Up` (and `Ctrl+Home` for the start). Shell shows recent messages first and reads older history in the background while preserving your reading position. Press `End`, `Ctrl+End` or click **Jump to latest** above the composer to return to the newest message. Send a clarification in the same conversation while the agent is working. Shell applies the viewing terminal’s color preference independently of whether the local runtime was launched with `NO_COLOR`.

## Documents and terminals

Use `/view PATH` or open a file in the **Files** panel. In a Markdown document, click a link or press `Enter` to choose one by its address. Relative links start at the document’s directory. Files, directories linked with a trailing slash, and `#heading` links open in the same pane; `Esc` returns to your reading position. Activating an HTTP or HTTPS link copies its address rather than launching a browser on the runtime host. Drag to select and copy text without following a link. Berry Code can also share a workspace document directly into the opposite pane with `show_document` and monitor background sessions with `watch_session`.

For a PDF, the agent can read the document, render selected pages as images and edit a retained copy. Inspect the result before exporting it to a workspace path. [Host tools](/external-tools)

`/terminal` or `Alt+T` opens an interactive PTY terminal. Each terminal has its own ID, virtual screen and process, co-owned with the host so agents with terminal grants can inspect or drive it through `terminal_list`, `terminal_open`, `terminal_read`, `terminal_type` and `terminal_close`. While you hold input focus (`held: true`), the agent cannot type into that terminal. A command that needs a visible interactive screen, such as a text editor or dev server, belongs in a terminal. A command run through `computer_exec` instead captures stdout/stderr and can accept later stdin through `computer_write_stdin`.

## Models and packages

Before you send anything, the chat footer shows the effective model, reasoning effort, token counts and local workspace path. An empty **New chat** previews the locally configured generation default — overlaid with any saved Shell-level `berry.code` model or effort preference — without creating a session or testing the provider connection. If a connected provider publishes its own catalog and the default model is not yet known, the footer shows **Runtime default**. Sending the first message admits the session and reports any connection error. `/new` opens an editable chat while the runtime creates its persistent session, and the footer then follows that session’s live settings and usage.

Use `/model` for the session’s model slots, `/model reset` to restore the baseline model, `/effort` for supported reasoning settings and `/theme` to preview and select a terminal color theme. On a `berry.code` chat, changing `/model` or `/effort` updates the active session and saves that preference in `shell.sqlite` for future new `berry.code` chats without mutating the runtime-wide default. Choosing a new runtime default generation model under `/runtime` clears a saved Shell model override so new chats follow the new runtime default.

Open `/runtime` for a modal dialog centered over both panes:

- **Configuration** — Edit runtime limits and compaction values, use `Space` to toggle switches, then `Tab` to **Save** or **Cancel** (`Esc` discards the draft).
- **Providers** — Choose a provider to add a named API key, replace, rename or remove it, or activate a saved connection. OpenAI also offers **Sign in with ChatGPT**.
- **Model** — Choose the runtime default for each model kind (`generation`, `classification`, `embedding`). The picker marks the active choice with an asterisk and lists each model alongside its provider.
- **Set secret** and listed secrets — Add runtime environment secrets through a masked prompt that writes straight to the host vault, bypassing session history, or remove selected secrets with `F8`.

Use the **Packages** panel to inspect (`F3`), launch in the current pane (`Enter`) or opposite pane (`F5`), view deployment history and roll back (`F7`), or remove (`F8`) a deployment. Each package launch starts a separate session that you can follow or reopen from `/sessions`. [Model settings](/models) · [Package management](/packages#manage-deployments)
