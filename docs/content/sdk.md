---
updated: "2026-12-17"
title: Use the Berry SDK with Python or TypeScript
description: Use the Python SDK or TypeScript SDK to start an agent, follow its output and read a saved result.
---

Use the SDK to start a session on a selected runtime, stream its events and retrieve the same session later. The examples use the Echo starter so you can run them without a model.

To isolate commands in Docker, configure a sandbox on the host and grant the agent access to Computer. [Run a command with Computer](/sandboxes#run-a-command-with-computer)

Create the [Echo starter](/reference/echo) or open `examples/echo` in a source checkout. From that directory, use these POSIX shell commands to start a private local runtime and deploy Echo.

```sh
export BERRY_CONFIG_DIR="$(mktemp -d)"
export BERRY_SERVER_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
berry runtime start --port 0
berry deploy . --json
```

In the same shell, run `export BERRY_RUNTIME_URL=http://127.0.0.1:PORT` with the port printed by `runtime start` and `export BERRY_BINDING=example.echo`. This is the deployed package name and selects its `main` target. Keep the token on the backend. A direct server connection uses the credentials supplied by its operator. [Hosting](/hosting#on-your-own-servers)

## Start a session

In a separate application directory, install the [SDK for your language](/reference/sdk) and save the matching example below. Start it in the same shell with `node start-session.mts` or `python start_session.py`. Both examples request a stream. The first event gives you the session ID. Each invocation starts a new session. Keep the returned session ID to reconnect. For a receipt alone, omit the streaming option and await `startSession` in Node.js or call `start_session` in Python.

```ts tab="Node.js" tab-group="language" title="start-session.mts"
import {Berry} from '@berry/sdk'

const berry = new Berry({
  url: process.env.BERRY_RUNTIME_URL!,
  token: process.env.BERRY_SERVER_TOKEN!,
})
try {
  const signal = AbortSignal.timeout(30_000)
  for await (const event of berry.startSession({binding: process.env.BERRY_BINDING!, input: {name: 'Ada'},
    persist: true}, signal, {stream: true})) {
    if (event.type === 'admitted') console.log('Session', event.value.sessionId)
    if (event.type === 'outcome') console.log(event.value)
  }
} finally {
  berry.dispose()
}
```

```python tab="Python" title="start_session.py"
import os
from contextlib import closing
from berry import Berry

berry = Berry(url=os.environ["BERRY_RUNTIME_URL"], token=os.environ["BERRY_SERVER_TOKEN"])
with closing(berry.start_session({"binding": os.environ["BERRY_BINDING"], "input": {"name": "Ada"},
                                "persist": True}, stream=True, timeout=30)) as events:
    for event in events:
        if event["type"] == "admitted":
            session = event["value"]["sessionId"]
            print("Session", session)
        elif event["type"] == "outcome":
            print(event["value"])

print(berry.read_session(session, timeout=30)["call"]["outcome"])
```

With Echo, the completed outcome contains the message `Hello, Ada!`. A new
client with the same access can read that outcome after a runtime restart.
For a retryable submission, save a unique `requestId` with the request before sending it. If the reply is lost, resend the identical request with that ID while the receipt is retained. [Request identity](/sessions#request-identity).

## Change a session model

For an agent that uses a model, inspect `listSessionModels` to find the available slots and settings. Use `configureSession` with the session ID and an update such as `{slot: "default", model: null}` to restore that slot’s baseline. The change applies to subsequent model calls. [Model overrides](/models#three-level-model-resolution) · [HTTP operations](/reference/http#session-lifecycle)

## Reconnect and send input

To try a two-way exchange, keep the SDK runtime and credentials from above. In another empty directory create the two files from the [review routine](/recovery#try-a-runtime-restart) and run `berry run . --persist --background --json --input "The migration is complete."` in the same profile. Set `BERRY_SESSION_ID` on the backend to the full `sessionId` in the receipt. Choose one of the programs below. Each reads the draft, closes that reader, sends one edit and opens a new stream after the draft’s position. To try the other language, start another session and replace `BERRY_SESSION_ID`.

```ts tab="Node.js" tab-group="language" title="continue-session.mts"
import {Berry} from '@berry/sdk'

const berry = new Berry({url: process.env.BERRY_RUNTIME_URL!, token: process.env.BERRY_SERVER_TOKEN!})
const id = process.env.BERRY_SESSION_ID!
const signal = AbortSignal.timeout(30_000)
try {
  let position: string | undefined
  for await (const event of berry.streamSessionEvents(id, {}, signal)) {
    if (event.type === 'output' && event.position) {
      console.log(event.value)
      position = event.position
      break
    }
  }
  if (!position) throw new Error('Expected a draft with a port position')
  await berry.writeSessionInput(id, {value: 'Monitor errors for one hour.'}, signal)
  for await (const event of berry.streamSessionEvents(id, {after: position, includeInput: true}, signal)) {
    if (event.type === 'input' || event.type === 'output' || event.type === 'outcome') console.log(event.type, event.value)
  }
  console.log((await berry.readSession(id, signal)).call.outcome)
} finally {
  berry.dispose()
}
```

```python tab="Python" title="continue_session.py"
import os
from contextlib import closing
from berry import Berry

berry = Berry(url=os.environ["BERRY_RUNTIME_URL"], token=os.environ["BERRY_SERVER_TOKEN"])
session = os.environ["BERRY_SESSION_ID"]
with closing(berry.stream_session_events(session, timeout=30)) as events:
    draft = next(e for e in events if e["type"] == "output" and e.get("position"))
    print(draft["value"])

berry.write_session_input(session, {"value": "Monitor errors for one hour."})
with closing(berry.stream_session_events(session, after=draft["position"], include_input=True)) as events:
    for event in events:
        if event["type"] in ("input", "output", "outcome"):
            print(event["type"], event["value"])
print(berry.read_session(session)["call"]["outcome"])
```

Run `node continue-session.mts` or `python continue_session.py`. Expect the original draft, then the accepted edit and the completed note. Use a fresh waiting session for each independent exercise. In an application, store the last processed position alongside the session ID. Use the same request ID rule for input writes. To branch a persistent run at a committed history position, call `forkSession` (TypeScript) or `fork_session` (Python), and pass `ancestors: true` / `ancestors=True` to `history.readEntries` / `history.read_entries` to include shared ancestor history. After the exercises, stop the private local host with `berry runtime stop` from the same profile. [Fork a saved session](/sessions#fork-a-saved-session) · [Execution guarantees](/recovery) · [HTTP event format](/reference/http#start-and-reconnect)
