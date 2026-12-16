---
title: Berry Shell
description: Work with chats, documents, processes and packages in the two-pane terminal.
---

In an interactive terminal, run `berry` in your project to open the coding agent. From the Berry repository root, `npm run cli` starts the same Shell. With no model configured, Shell opens **Providers** so you can [connect your own key](/quickstart#connect-your-model).

The left pane opens the chat. Use the other pane to inspect sessions, packages, workspace files or a live terminal while the conversation continues. Type `/` in the composer to browse the command menu. Type any part of a name to narrow that list. Select `/runtime` for runtime settings or `/help` for the available commands.

## Navigate and resume

Use `/sessions`, `/files` or `/packages` to open a panel. In split view, an already visible panel receives focus. When the chat fills the terminal or the opposite pane holds a chat or a terminal, the new screen opens over the calling chat. Esc goes back within the selected screen. At its root, Esc opens a menu over the same pane. Enter selects a screen and Esc dismisses the menu. During an agent reply, the first Esc interrupts it. `/new` opens a persistent Shell session and `/quit` exits the workbench. The local Shell saves workspace state, including pane routes, chat drafts and scroll positions. Use `berry session open SESSION_ID` to reopen a retained session.

Ctrl+F1 shows or hides the left pane and Ctrl+F2 the right. Ctrl+P toggles the pane opposite the cursor. Tab or `/focus` switches focus when both panes are open. Use `/zoom` to toggle the opposite pane. Ctrl+O hides the panels and opens the workspace terminal when available. Press Ctrl+O again to return to the same layout. Hidden chats, file selections and terminal processes stay open.

Scroll up with a touchpad, wheel or Page Up. Shell shows recent messages first and reads older history in the background. Incoming output and earlier pages preserve your reading position. End or **Jump to latest** above the composer returns to the newest message. Send a clarification in the same conversation while the agent is working.

## Documents and terminals

Use `/view PATH` or open a file in the Files panel. In a Markdown document, click a link or press Enter to choose one by its address. Relative links start at the document’s directory. Files, directories linked with a trailing slash, and `#heading` links open in the same pane; Esc returns to your reading position. Activating an HTTP or HTTPS link copies its address rather than launching a browser on the runtime host. Drag to select and copy text without following a link.

For a PDF, the agent can read the document, render selected pages as images and edit a retained copy. Inspect the result before exporting it to a workspace path. [Host tools](/external-tools)

`/terminal` opens a terminal. A terminal has its own ID, screen and process. A command that needs a visible interactive screen, such as a text editor, belongs in that terminal. A command run through `computer_exec` can instead return captured output and accept later stdin through `computer_write_stdin`.

## Models and packages

Before you send anything, the chat footer shows the model, reasoning effort, token counts and local workspace path. An empty Chat panel previews the locally configured generation default without creating a session or testing the provider connection. If a provider publishes its own catalog and the model is not yet known, the footer shows **Runtime default**. The runtime can issue the session ID before the first message reaches a provider. The first message that needs the model reports any connection error. `/new` opens an editable chat while the runtime creates its persistent session. The footer then follows that session’s settings and usage.

Use `/model` for the session’s model slots, `/model reset` to restore the baseline model, `/effort` for supported reasoning settings and `/theme` to preview a terminal theme.

Open `/runtime` for a dialog centered over both panes. Under **Configuration**, edit values, use Space to toggle switches, then Tab to **Save** or **Cancel**. Esc discards the configuration draft. Under **Providers**, choose a provider to add a named API key, replace or remove it, or activate a saved connection. OpenAI also offers **Sign in with ChatGPT**. Choose a runtime default under **Model** for its kind. The picker shows the selected model with an asterisk and lists each model alongside its provider. Use the Packages panel to inspect or run a deployment. A package launch starts a separate session. Find it in `/sessions` to follow progress or reopen its interface. [Model settings](/models) · [Package management](/packages#manage-deployments)
