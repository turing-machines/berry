---
title: Quickstart
description: Launch Berry Shell, connect your model and give the coding agent a project.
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

Pick a model if prompted. Press Esc until you see the chat.

Type `/quit` to exit. To reopen Shell, run `berry` or, from source, `npm run cli`.

## Run from source

To run Shell from a checkout, use Git and Node.js 26.13.0.

```sh
git clone https://github.com/turing-machines/berry.git
cd berry
npm run dependencies:install
npm run cli
```

Linux and WSL also need Python 3, Make and a C++ compiler. On macOS, install the Xcode Command Line Tools.

## Use Berry in your own project

If you installed the package, run `berry` in your project. For a source checkout, run the snippet for your terminal from the Berry repository. Then switch to your project directory and run `berry` to open Shell there.

**Linux, WSL and macOS**

```sh
berry_source="$PWD/cli/main.ts"
berry_node=$(node -p "process.execPath")
berry() { "$berry_node" "$berry_source" "$@"; }
```

**Windows PowerShell**

```powershell
$berrySource = (Resolve-Path .\cli\main.ts).Path
$berryNode = node -p "process.execPath"
function berry { & $berryNode $berrySource @args }
```

## Try the web chat

With a generation model configured, use the `berry` command above from the Berry repository root.

```sh
berry run examples/web-chat
```

The chat opens in your browser. Attach a text file and ask a question about its contents.

## Try Deep Researcher

From the same repository root, start Deep Researcher.

```sh
berry run agents/deep-researcher
```

In the browser, attach a text file containing “The release review begins on Thursday at 14:00 UTC. Mira owns the review.” Ask “Using only the attached handover, when does the release review begin and who owns it? Quote the source.” Check the answer and its citation against the file.

To try public web research, ask “How far ahead can NOAA forecast the northern lights?” The report can cite the sources the search and download providers make available.

For a terminal workspace with chat, documents and live terminals, [open Berry Shell](/shell).

Other ready-to-run projects live under `examples/` and `agents/` in the same repository.

[Build your own agent](/routines) · [Reconnect after a restart](/recovery#try-a-runtime-restart) · [Call an agent from your application](/sdk)
