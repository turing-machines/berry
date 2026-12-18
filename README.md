# Berry Runtime

**The agent proposes. Berry decides what runs.**

Berry is an open-source runtime for AI agents, built from first principles. We distilled agent harnesses into five [core primitives](docs/content/overview.md#runtime-primitives) — sessions, threads, calls, ports, and immutable history.

- **Control every call.** Berry checks permissions, schemas, and budgets before execution.
- **Resume after a restart.** Persistent sessions retain completed work and pending approvals.
- **No blind retries.** If a payment may have gone through, Berry records `unknown` and keeps the call receipt.

Write agents in Markdown, JavaScript, TypeScript, or Python. Run them locally or on your own servers.

## Install Berry

### Set up with your coding agent

Open your project in your coding agent and paste this prompt into the chat to install the [runtime skill](https://docs.strawberry.ai/skills/runtime/SKILL.md) and Berry.

```text title="Copy for agent"
Install the Berry skill from https://docs.strawberry.ai/skills/runtime/SKILL.md in this project and install the Berry runtime.
```

### Or install manually

**macOS (Apple Silicon) and Linux / WSL (x64)**

```sh
curl -fsSL https://pkg.strawberry.ai/install.sh | sh
```

**Windows (x64) · PowerShell**

```powershell
irm https://pkg.strawberry.ai/install.ps1 | iex
```

Open a new terminal in your project and start Berry Shell.

```sh
berry
```

## Connect your model

In **Providers**, choose how to connect.

- **Subscription** — Select **OpenAI** → **Sign in with ChatGPT** and complete sign-in in your browser.
- **API key** — Choose your provider, select **Add API key**, name the connection and save your key.

Pick a model if prompted. Press Esc until you see the chat. Send a message to start a persistent **Berry Code** (`berry.code`) session, or press `Esc` at the chat root to switch panels without starting a session.

Type `/quit` or press `Alt+Q` to exit. To reopen Shell, run `berry` or, from source, `npm run cli`. To run Berry Code directly on a one-shot prompt from the command line, run `berry run berry.code --input "Summarize this repository"`.

## Berry Shell

[Berry Shell](cli/shell/) is the CLI’s two-pane terminal workbench. Browse workspace files, manage runtime providers, models, secrets and packages, inspect or switch sessions, and attach interactive PTY terminals without starting an agent session.

Its default chat agent is [Berry Code](agents/code/) (`berry.code`), a standalone coding agent package built on Berry Runtime that also runs directly via the CLI (`berry run berry.code`) and SDK. From your terminal, you can build apps and libraries, create agents for the runtime, automate tasks, debug code, inspect and edit PDFs, and run tests and evals. Connect with your provider subscription or API key.

<table>
  <tr>
    <td width="50%"><a href="assets/berry-shell-files.png"><img src="assets/berry-shell-files.png" alt="Berry Shell editing TypeScript and running tests beside the file manager"></a></td>
    <td width="50%"><a href="assets/berry-shell-runtime.png"><img src="assets/berry-shell-runtime.png" alt="A document and coding session with runtime settings open"></a></td>
  </tr>
</table>

## What the runtime gives every agent

- **Model and provider independence.** Compose generation, classification, embeddings, live audio, media, MCP tools, and external coding agents (ACP) in one package. Switch between OpenAI (API key or Sign in with ChatGPT), Anthropic, Gemini, and OpenRouter without rewriting agent logic.
- **Isolation by default.** JS/TS code runs in a child process under Node's read-only `--permission` sandbox; Python runs in isolated mode (`-I`); API keys live in an encrypted vault outside workspaces and session history.
- **Safe pauses, restarts, forks, and deploys.** Persistent sessions survive disconnects and restarts, can be forked from any committed history position with `berry session fork`, and new deployments pin in-flight runs to their original package digest so updates never break waiting sessions.
- **Private execution, clean user interfaces.** Sub-agents start private and publish filtered threads (`output` or `duplex`) without leaking system prompts or raw tool arguments — while letting users steer running work mid-flight.
- **Built-in evaluations.** Test prompt and code changes against saved cases with hard spend ceilings via `berry eval --budget-usd` and diff outcomes with `berry eval compare`.

## Markdown routines

**Generator** · `summary.md`

```markdown
---
kind: generation
provider: openrouter
model: anthropic/claude-haiku-4.5
---
Summarize the support request in one sentence. Include the issue and who it affects.
```

**Classifier** · `priority.md`

```markdown
---
kind: classification
provider: openrouter
model: typesafe/jev-1.14
outputSchema:
  type: string
  enum: [urgent, routine]
---
Return urgent if the customer reports an ongoing outage. Otherwise return routine.
```

## Run from source

To run Shell from a checkout, use Git and Node.js 26.13.0. Each source checkout automatically uses its own isolated development profile, separate from an installed Berry.

```sh
git clone https://github.com/turing-machines/berry.git
cd berry
npm run dependencies:install
npm run cli
```

Linux and WSL also need Python 3, Make and a C++ compiler. On macOS, install the Xcode Command Line Tools.

## Develop

[Quickstart](docs/quickstart.md) · [Shell guide](docs/content/shell.md)

Included agents and examples:

- **Shell & agents:** [Berry Shell](cli/shell/), [Berry Code](agents/code/), [Deep Researcher](agents/deep-researcher/), [Autoresearch](agents/autoresearch/)
- **Business workflows:** payment tracing, invoice reconciliation, contract review (510-contract CUAD corpus), freight audits, delivery claims, and fleet API migration in [examples/business/](examples/business/README.md)
- **Apps & interfaces:** bundled web apps (React, Vue, Express, Hono, Flask, Ruby, Java) in [examples/web-apps/](examples/web-apps/README.md), plus [web chat](examples/web-chat/) and [TUI chat](examples/tui-chat/)

Documentation:

- **Concepts:** [Overview](docs/content/overview.md) · [Why agents need a runtime](docs/content/why-a-runtime.md) · [Recovery guarantees](docs/content/recovery.md)
- **Build & deploy:** [Routines](docs/content/routines.md) · [SDK (TypeScript & Python)](docs/content/sdk.md) · [Self-hosting](docs/content/hosting.md) · [Evaluations](docs/evaluations.md)
- **Architecture:** [Runtime internals](runtime/README.md) · [Examples](examples/README.md) · [Berry UI](berry-ui/) · [Contributing](CONTRIBUTING.md)

Berry Cloud is unavailable in this release (TBA). Local and self-hosted runtimes work offline with your own credentials.

[Apache-2.0](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
