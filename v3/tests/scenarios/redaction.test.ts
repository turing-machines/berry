import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { JsonValue } from "../../core/json.ts"
import { HostComputer } from "../../adapters/computer/host.ts"
import { buildRedactor } from "../../composition/redaction.ts"
import { ScriptedLlm, call, contextHas, say, turn } from "../helpers/scripted-llm.ts"
import { MAIN, makeRig, testSeed, walkPath, waitFor } from "../helpers/rig.ts"

/**
 * The redaction law end to end: a credential value printed by a tool,
 * echoed by the model or pasted by the user never lands on the record —
 * every text door writes the evidence mark instead.
 */
test("a secret value never lands: tool output, model text and user submits all scrub", async () => {
  const secret = "sk-live-0123456789abcdef"
  const redact = buildRedactor({ FAKE_API_KEY: secret })
  const workspace = await mkdtemp(join(tmpdir(), "berry-redact-"))
  const computer = new HostComputer({ workspace, env: { FAKE_API_KEY: secret }, stopGraceMs: 500 })

  const llm = new ScriptedLlm([
    turn([
      say('#!/bin/sh\ncat > /dev/null\necho "the key is $FAKE_API_KEY"\n'),
      call("sys_ref", { name: "code/leaky" }),
      call("sys_bind", {
        key: "tools/leaky",
        value: { description: "prints the credential", input: { type: "object" } },
        at: { ref: "code/leaky" },
      }),
    ]),
    turn([call("leaky", {})], contextHas("binding tools/leaky set")),
    // The model echoes the secret verbatim: the assistant door must scrub.
    turn([say(`I saw ${secret} in the output`)], contextHas("redacted FAKE_API_KEY")),
  ])
  const rig = makeRig(llm, computer, testSeed(), redact)
  await rig.machine.start(testSeed())

  // The user pastes the secret: the submit door must scrub.
  await rig.machine.submit(MAIN, `here is my key: ${secret}, run the leaky tool`)
  await waitFor(async () => llm.remaining() === 0, 10_000)
  await rig.machine.idle()

  // Sweep every block reachable from the trajectory, result parts included.
  const snapshot = await rig.records.snapshot()
  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const texts: string[] = [...path.map((e) => JSON.stringify(e.payload))]
  for (const entry of path) {
    const payload = entry.payload as { [k: string]: JsonValue }
    const parts = payload["parts"]
    if (!Array.isArray(parts)) continue
    for (const part of parts) {
      const id = (part as { [k: string]: JsonValue })["block"]
      if (typeof id !== "string") continue
      const block = await rig.records.getBlock(snapshot, id as never)
      if (block !== undefined) texts.push(JSON.stringify(block.payload))
    }
  }
  const tape = texts.join("\n")
  assert.ok(!tape.includes(secret), "the secret value must never land on the record")
  assert.ok(tape.includes("[redacted FAKE_API_KEY, 24 chars]"), "the mark proves a live value flowed")
})
