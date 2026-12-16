---
title: Sandboxes
description: Run a command on your computer or in a local Docker sandbox.
---

## Run a command with Computer

Computer runs commands with your OS user's permissions by default. Only run trusted code and commands. For isolation, [configure a local Docker image](#use-a-sandbox-on-your-own-computer) before running the agent. Managed sandboxes in Berry Cloud are unavailable (TBA).

Start a project in a new directory.

```sh
mkdir sandbox-demo
cd sandbox-demo
berry init
berry runtime use local
```

### Ask a model to check the environment

Choose a [generation model that supports tools](/models#choose-a-model). Replace the generated `agent.md` with this routine. The project can use the manifest from `berry init`.

```markdown title="agent.md"
---
tools:
  - computer_exec
---
Use computer_exec to check the Python installation when asked.
```

```sh
berry run . --input "Which Python version is installed, and can it import sqlite3?"
```

Inspect the available commands and their input schemas with [`operation_list`](/tools#tool-discovery) when changing hosts.

### Run a fixed command from JavaScript

Create these two files in a new empty directory. From that directory, run `berry run .` to check the Python version on a host or Docker image with `python3` installed. This example needs no model.

```json title="berry.json"
{
  "name": "example.python-version",
  "main": "MAIN.mjs#main"
}
```

```js title="MAIN.mjs"
export async function main(input, ctx) {
  const call = await ctx.call("computer_exec", {command: "python3", args: ["--version"]})
  const result = await call.wait()
  if (result.status !== "completed") throw new Error(JSON.stringify(result))
  if (result.value.exitCode !== 0) throw new Error(result.value.stderr)
  return result.value.stdout.trim()
}
```

Start the routine with the [Runtime SDK](/sdk#start-a-session) or CLI. [Computer tools](/external-tools#computer)

## Where commands run

| Selected runtime | Where `computer_exec` runs |
| --- | --- |
| Local, default settings | Directly on your computer, with your OS user’s permissions. Use this placement for trusted commands. |
| Local, with a sandbox image configured | In a Linux Docker sandbox on your computer. |

### Use a sandbox on your own computer

Use the [JavaScript example](#run-a-fixed-command-from-javascript) above. Choose an installed Linux Docker image that contains `python3`. With Docker running, open a fresh POSIX shell and replace `IMAGE` with your image name. This starts a separate local Berry profile on a free port.

```sh
image_id=$(docker image inspect --format '{{.Id}}' IMAGE)
export BERRY_CONFIG_DIR="$(mktemp -d)"
export BERRY_HOST_CONFIG="$BERRY_CONFIG_DIR/host.json"
printf '{"sandbox":{"image":"%s"}}\n' "$image_id" > "$BERRY_HOST_CONFIG"
berry runtime use local
berry runtime start --port 0
berry run .
berry runtime stop
```

The result shows the Python version in your Docker image. To use Docker with your regular local host, set `sandbox.image` in its host configuration to the immutable image ID or repository digest and restart that host. For sandboxed native actions, the image must supply the interpreter at `/usr/local/bin/node` for Node.js or `/usr/bin/python3` for Python. [Runtime configuration](/configuration)

## Files and sandbox release

Computer starts in the mounted workspace. Write files there when another command or an authorized session on the same workspace will need them. Use `/tmp` for scratch files. Releasing the sandbox stops its processes and discards scratch files. The workspace survives release.

For an interactive process, use the returned process handle in its original sandbox. If the sandbox disappears after a command was dispatched, check the original call receipt before running it again. [Uncertain outcomes](/troubleshooting#when-an-external-action-might-already-have-happened)

## Grant and withdraw access for a run

To try session grants with the [JavaScript routine](#run-a-fixed-command-from-javascript), run `berry deploy . --json` and use the returned package `name` as the session’s `binding` in the [SDK](/sdk#start-a-session). Start one session with `{binding, input: null, persist: true}` to use the prepared grants. To withhold all child tools, start a second session with `{binding, input: null, persist: true, permissions: [binding]}`. The second grant allows only the entry routine. The first child operation, `computer_exec` in this example, cannot start. Check the root outcome before looking for a child receipt.

To remove Computer from a Markdown agent, remove it from `tools` and redeploy. For code, restrict the session grants and remove the call. Stop any admitted session that must lose access. Check the receipt for any command already dispatched. [Execution and recovery](/recovery)
