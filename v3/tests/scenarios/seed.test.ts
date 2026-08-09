import { test } from "node:test"
import assert from "node:assert/strict"
import { resolve } from "node:path"
import { seedFromDirectory } from "../../composition/seed.ts"
import { ScriptedLlm, say, turn } from "../helpers/scripted-llm.ts"
import { MAIN, makeRig, waitFor } from "../helpers/rig.ts"

const SEED_DIR = resolve(import.meta.dirname, "..", "..", "seed")

import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { Machine } from "../../machine/machine.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { boot } from "../../machine/boot.ts"
import { bindingKeyFrom, toolNameFrom } from "../../core/names.ts"
test("the filesystem seed image derives binding and tool names from paths", async () => {
  const seed = await seedFromDirectory(SEED_DIR)
  assert.ok(seed.identity.includes("You are Berry"))
  assert.ok(seed.instructions.some((i) => i.key === "prefix/instructions/machine.md"))
  const bash = seed.tools.find((t) => t.name === "bash")
  assert.ok(bash, "the tools/bash directory derives the ToolName")
  assert.ok(bash!.implementation.startsWith("#!/usr/bin/env node"))
  assert.ok(bash!.descriptor.description.length > 0)
})

test("booting from the seed declares the seeded tools and standing instructions", async () => {
  const seed = await seedFromDirectory(SEED_DIR)
  const llm = new ScriptedLlm([turn([say("ready")])])
  const rig = makeRig(llm, undefined, seed)
  await rig.machine.start(seed)

  await rig.machine.submit(MAIN, "hello")
  await waitFor(async () => llm.remaining() === 0)
  await rig.machine.idle()

  const context = llm.seen[0]!
  // THE IDENTITY IS A BINDING, like every other standing text. It used to
  // reach the model only by being the oldest block on the trajectory —
  // which meant the first window floor laid in front of it would take the
  // machine's own name away, silently. Standing state projects by ADDRESS,
  // out of the store, so it survives any compaction; nothing the model
  // reads may depend on where the window happens to start.
  assert.ok(context.system.some((s) => s.includes("You are Berry")), "the identity stands as a prefix, not as a position")
  assert.ok(context.system.some((s) => s.includes("Operating the machine")))
  // And the installation itself is NOT conversation: a fresh machine's
  // window holds the one thing that was said to it.
  const window = context.messages.filter((message) => message.role !== "system")
  assert.equal(window.length, 1, "one message stands: the greeting")
  assert.ok(JSON.stringify(window).includes("hello"))
  const toolNames: readonly string[] = context.tools.map((t) => t.name)
  assert.ok(toolNames.includes("bash"))
  assert.ok(toolNames.includes("sys_read"))
})

test("a seed edited mid-life reconciles into the record, never into the window", async () => {
  // THE QUESTION THIS ANSWERS: is the window clean because of something
  // that ran once at birth, or because of a law? A seed edited years into a
  // machine's life reconciles NEW installation records at the tip — right
  // in the middle of a conversation — and they are installation exactly as
  // much as the first ones were. Position cannot decide this; provenance
  // can, so it does.
  const first = await seedFromDirectory(SEED_DIR)
  const records = new MemoryRecords()
  const table = new SystoolTable({ computer: false })
  await boot(records, table, first)

  const store = new MemoryRecords()
  void store
  const llm = new ScriptedLlm([turn([say("ready")]), turn([say("still ready")])])
  const machine = new Machine({
    records,
    blobs: new MemoryBlobs(),
    llm,
    config: { llm: { model: { provider: "scripted", model: "test" } }, toolStepLimit: 4, stopGraceMs: 200 },
  })
  await machine.start(first)
  await machine.submit(MAIN, "hello")
  await waitFor(async () => llm.remaining() === 1)
  await machine.idle()

  // Composition edits the seed and the machine restarts: new instruction
  // text, a new tool, both landing as records at the current tip.
  const edited = {
    ...first,
    instructions: [...first.instructions, { key: bindingKeyFrom("prefix/zebra"), text: "A LATER STANDING LAW" }],
    tools: [
      ...first.tools,
      {
        name: toolNameFrom("later_tool"),
        descriptor: { description: "added later", input: { type: "object" } },
        implementation: "#!/usr/bin/env node\n// THE SOURCE OF A LATER TOOL\n",
      },
    ],
  }
  await machine.start(edited)
  await machine.submit(MAIN, "hello again")
  await waitFor(async () => llm.remaining() === 0)
  await machine.idle()

  const context = llm.seen[1]!
  const window = JSON.stringify(context.messages.filter((message) => message.role !== "system"))
  assert.ok(!window.includes("THE SOURCE OF A LATER TOOL"), "a tool's source is never conversation, whenever it lands")
  assert.ok(!window.includes("A LATER STANDING LAW"), "nor is an instruction's text")
  assert.ok(!window.includes("sys_bind"), "nor the bind pairs that put them in place")
  assert.ok(window.includes("hello again"), "what was said stands")
  assert.ok(window.includes("ready"), "and so does what was answered")
  // Nothing was lost: the new standing state projects by address.
  assert.ok(context.system.some((entry) => entry.includes("A LATER STANDING LAW")))
  assert.ok(context.tools.some((tool) => tool.name === "later_tool"))
  await machine.stop()
})
