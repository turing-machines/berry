---
title: Quickstart
description: Install Berry, open Berry Shell, connect your model and run Berry Code or another agent.
---

## Set up with your coding agent

Open your project in your coding agent and paste this prompt into the chat to install the [runtime skill](../.agents/skills/runtime/SKILL.md) and Berry.

```text title="Copy for agent"
Install the Berry skill from ../.agents/skills/runtime/SKILL.md in this project and install the Berry runtime.
```

<!-- installation -->

## Connect your model

In **Providers**, choose how to connect.

- **Subscription** — Select **OpenAI** → **Sign in with ChatGPT** and complete sign-in in your browser.
- **API key** — Choose your provider, select **Add API key**, name the connection and save your key.

Pick a model if prompted. Press Esc until you see the chat. Send a message to start a persistent **Berry Code** (`berry.code`) session, or press `Esc` at the chat root to switch panels without starting a session.

Type `/quit` or press `Alt+Q` to exit. To reopen Shell, run `berry` or, from source, `npm run cli`. To run Berry Code directly on a one-shot prompt from the command line, run `berry run berry.code --input "Summarize this repository"`.

## Run from source

To run Shell from a checkout, use Git and Node.js 26.13.0. Each source checkout automatically uses its own isolated development profile, separate from an installed Berry.

```sh
git clone https://github.com/turing-machines/berry.git
cd berry
npm run dependencies:install
npm run cli
```

Linux and WSL also need Python 3, Make and a C++ compiler. On macOS, install the Xcode Command Line Tools.

## Try the web chat

After connecting your model, run this from the Berry repository root.

```sh
npm run cli -- run examples/web-chat
```

The chat opens in your browser. Attach a text file and ask a question about its contents.

## Try Deep Researcher

From the same repository root, start Deep Researcher.

```sh
npm run cli -- run agents/deep-researcher
```

In the browser, attach a text file containing “The release review begins on Thursday at 14:00 UTC. Mira owns the review.” Ask “Using only the attached handover, when does the release review begin and who owns it? Quote the source.” Check the answer and its citation against the file.

To try public web research, ask “How far ahead can NOAA forecast the northern lights?” The report can cite the sources the search and download providers make available.

For the two-pane terminal workbench with chats, workspace files, live terminals and runtime settings, [read the Berry Shell guide](/shell).

Other ready-to-run projects live under `examples/` and `agents/` in the same repository.

[Build your own agent](/routines) · [Reconnect after a restart](/recovery#try-a-runtime-restart) · [Call an agent from your application](/sdk)
