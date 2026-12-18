---
updated: "2026-12-17"
title: Packages
description: Declare a package, share its routines and deploy a revision to a runtime.
---

A package is a directory. Its `berry.json` names the package and maps callable names to files inside it. The host packs the directory into a canonical archive and identifies those bytes by SHA-256. A deployment associates the package name with one stored digest.

## Read a manifest

The Echo starter declares `"main": "MAIN.mjs#echo"`. Calling `example.echo` runs the exported JavaScript function `echo`. A library can offer named `entries` without a `main`. For example, the `berry.ui` manifest in the checkout contains these entries.

```json title="packages/ui/berry.json"
{
  "name": "berry.ui",
  "entries": {
    "gen_ui": "gen_ui.mjs#gen_ui",
    "ui.ground": "ground.mjs#ground"
  }
}
```

| Field | Meaning |
| --- | --- |
| `name` | Public package name, required to deploy by name. |
| `main` | Default routine target, such as a Markdown file or `file.mjs#function`. |
| `entries` | Map of additional entry names to relative routine targets. |
| `dependencies` | Map of package names to directory paths, exact `sha256:…` digests or `*` for the deployed version. |
| `models` | Named model slots, their optional selections and settings. [Model resolution](/models#three-level-model-resolution) |
| `runner` | Explicit runner selection for the package. The host otherwise selects by target filename. |
| `ui` | Relative directory containing the terminal or web interface. |
| `description` | Human-readable package description. |

## Use a package by name

The web chat declares `"berry.ui": "../../packages/ui"` under `dependencies`. A Markdown routine can list `berry.ui/gen_ui` in `tools` to offer that entry, or `berry.ui` to offer the dependency's named entries. Use a single qualified entry to restrict what the model sees. Each dependency resolves its own imports. Installing a package on the host does not make it an implicit dependency. Reusable packages in the repository include `berry.ui`, `berry.mcp`, `berry.skills` and `berry.planning` (shared, revisable workspace plans). [Web chat quickstart](/quickstart#try-the-web-chat)

## Add a user interface

Set `ui` to a directory inside the package. For a web app, put `index.html` and the built assets there. For a terminal interface, provide a `launch.json` with a `command` argument array in the UI directory or package root. The `main` field still selects the session routine. Run `berry run .` from an interactive terminal to launch the interface. Use `--export` only for a named routine. [Web chat](/quickstart#try-the-web-chat) · [Session commands](/sessions#start-a-session)

## Third-party npm and Python dependencies

The archive excludes `node_modules`, `.venv`, `__pycache__` and `.env`. File contents and executable bits affect the digest. Use the same checkout settings and file modes when comparing builds.

- **JavaScript / TypeScript:** Ship `package.json` and `package-lock.json` alongside your package files. A runner working directly from a directory can read an existing `node_modules` there. For archived packages, the local host prepares dependencies with `npm ci --ignore-scripts` and grants the runner read access. Include any local dependency archives referenced by the lockfile.
- **Python:** Ship `requirements.txt` (or a local `.venv` during directory development). The host creates a content-addressed virtual environment per `requirements.txt` and runs the routine under `python -I` so it uses only that package's environment without leaking host `PYTHONPATH` or user site-packages.

For an offline host, include required modules and local archives for any dependencies the package manager would otherwise download.

## Connect external services

Declare the [host tools](/external-tools) a Markdown routine needs. A code routine can invoke a permitted binding by name. To call an HTTPS API, use `http_request`. The host can resolve a named secret for a header such as `{"Authorization":{"secret":"SERVICE_TOKEN","prefix":"Bearer "}}`. Check the returned HTTP status as well as the call outcome.

For an MCP server, declare the `berry.mcp` package in `dependencies`. In a checkout, use the relative path to `packages/mcp`. Use `"berry.mcp": "*"` only when that name is installed on the selected runtime. List `berry.mcp` in Markdown `tools` to offer `mcp_list`, `mcp_call` and `mcp_close`. The package uses HTTP or a child process, depending on the transport. The host must grant the required operations.

## Wait in code

The built-in JavaScript, TypeScript and Python runners can release a worker while a routine waits. Start with `--persist` for recovery across runtime restarts. See [replay and explicit continuations](/recovery#choose-how-a-routine-waits) before writing code that performs external actions.

## Check, build and deploy

From the repository root, try the model-free Echo package.

```sh
berry check examples/echo --json
berry build examples/echo
berry deploy examples/echo --json
berry run example.echo --input '{"name":"Ada"}'
```

`check` reads and packs the source closure. Run the entry with representative input to verify its behavior. `build` writes `examples/echo/dist/example.echo.tgz` by default, resolving local directory dependencies into exact `sha256` digests inside the archive's `berry.json`. Use `--output` to write a new file at a different path. `deploy` stores local directory dependencies as content-addressed blobs in `PackageStore` and registers only the root package on the current runtime. Stored packages never contain path dependencies and resolve only explicitly declared `dependencies`. The deployment receipt includes `name`, `digest` and the deployment `id`. For a named entry, use `berry run NAME --export ENTRY`. [SDK example](/sdk#start-a-session)

## Manage deployments

Use `berry session start example.echo --persist --input '{"name":"Ada"}' --json` for a receipt without opening a viewer. The returned `sessionId` identifies this run. [Observe it](/sessions#observe-and-continue).

Open **Packages** in [Berry Shell](/shell) to inspect a package and its deployment history, select an earlier deployment or remove the active name. Rollback creates a deployment pointing at the earlier digest. A dependency pinned by digest keeps that identity. A `*` dependency resolves through the active name on new admissions and on the next compatible turn of an idle session. In-flight calls, historical calls and imperative replay stacks keep their captured package identities; idle sessions waiting for input adopt compatible deployments and rollbacks on their next message while preserving retained history, state and session model overrides.

The host management API serves `GET /packages`, `POST /packages` (store an unnamed dependency blob), `GET /packages/:name` and `GET /packages/:name/deployments`. Deploy to `PUT /packages/:name` with an archive or a stored digest. Roll back with `POST /packages/:name/rollback` and a `deploymentId`. `DELETE /packages/:name` removes the name. `DELETE /packages/:name/deployments/:id` deletes an inactive history entry. These operations require the runtime management credential.

## Use Agent Skills and MCP together

An Agent Skill supplies instructions for a task. An MCP server exposes tools the agent can call. For example, a review skill can describe which release notes to check, while the [Berry documentation server](/agents#connect-through-mcp) lets the agent look up the current API.

The [Berry Code manifest](https://github.com/turing-machines/berry/blob/main/agents/code/berry.json) declares both packages. From a project under `examples/` in a Berry checkout, use the same relative paths in `berry.json`.

```json
{
  "main": "review.md",
  "dependencies": {
    "berry.skills": "../../packages/skills",
    "berry.mcp": "../../packages/mcp"
  }
}
```

In `review.md`, list `berry.skills/skill_list`, `berry.skills/skill_read` and `berry.mcp` under `tools`. Grant only the file and network access this task requires.

1. Call `skill_list` to discover skills. Use `skill_read` to read the selected `SKILL.md` and any required reference.
2. Use `mcp_list` to inspect the documentation server. Call its `search` tool through `mcp_call` with the query `crash recovery`.
3. Read the matching [recovery guide](/recovery) with `get_page`, check the claim against the guide and close the connection with `mcp_close`.

The [berry.skills package](https://github.com/turing-machines/berry/tree/main/packages/skills) reads bundled skills and workspace skills under `.agents/skills` or `.claude/skills`. Loading instructions does not grant permission to invoke tools.
