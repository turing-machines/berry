# Web chat agent

From this directory run the command and open its private link.

```sh
berry run .
```

The CLI prints a private link to the [app](web/index.html). The [entrypoint](MAIN.mjs) receives input. The [chat prompt](chat.md) answers using the tools listed in its frontmatter, including the callable exports of `berry.ui` and `berry.mcp`. Progress appears as a status update. To save the conversation across runtime restarts, launch with `berry run . --persist`.

The chat routine forwards tool writes to its own output. The entrypoint starts that routine as a child and forwards its output through the session port. The active chat routine receives clarifications on that same input port.

Choose **Attach files** to send one or more files, with or without a question. For example, attach a text file and ask the agent to find a line in it. Ask “Make a packing checklist” to get an editable A2UI card through the `berry.ui` package. Reopening a saved chat restores the published card. Field edits are local to the open card.

Use `berry session list` to find the session. Choose the runtime’s default generation model with `berry runtime models`.

Use `berry session open SESSION_ID` to reopen the same chat in your browser.
Each session has its own publication origin. Local links open on the computer
running Berry.
