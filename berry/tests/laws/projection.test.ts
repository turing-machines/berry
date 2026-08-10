import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { Bytes } from "../../core/codec.ts"
import { CODEC } from "../../core/codec.ts"
import { blockTypeFrom } from "../../core/names.ts"
import { isFault } from "../../core/fault.ts"
import { materializePipe, projectProgramBytes, routeOf } from "../../machine/projection.ts"
import type { MaterializeSource } from "../../machine/projection.ts"

const utf8 = new TextEncoder()
const provenance = { kind: "machine", data: null }

const msg = (payload: JsonValue, parents: readonly Block["id"][] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

const rig = (bytesByBlob: ReadonlyMap<string, Bytes> = new Map()) => {
  const blocks = new Map<string, Block>()
  const source: MaterializeSource = {
    block: (id) => blocks.get(id),
    blobBytes: async (blob) => bytesByBlob.get(blob),
  }
  const add = (block: Block): Block => {
    blocks.set(block.id, block)
    return block
  }
  return { source, add }
}

const blobFixture = (text: string) => {
  const bytes = utf8.encode(text)
  const blob = CODEC.blobId(bytes)
  const descriptor = Block.create({
    type: blockTypeFrom("blob"),
    payload: { blob, mediaType: "text/plain", size: bytes.byteLength },
    provenance,
    parents: [],
  })
  return { bytes, blob, descriptor }
}

const rejectsFault = async (act: Promise<unknown>, code: string): Promise<void> => {
  await assert.rejects(act, (error: unknown) => isFault(error) && error.fault.code === code)
}

test("§11.15 a blob becomes its raw bytes", async () => {
  const { bytes, blob, descriptor } = blobFixture("raw payload")
  const { source, add } = rig(new Map([[blob, bytes]]))
  add(descriptor)
  assert.deepEqual(await materializePipe(source, descriptor.id), bytes)
})

test("§11.15 one text part becomes UTF-8, one JSON part becomes canonical JSON", async () => {
  const { source, add } = rig()
  const text = add(msg({ role: "user", parts: [{ kind: "text", text: "line" }] }))
  assert.deepEqual(await materializePipe(source, text.id), utf8.encode("line"))
  const value = { b: 1, a: [true, null] }
  const json = add(msg({ role: "assistant", parts: [{ kind: "json", value }] }))
  assert.deepEqual(await materializePipe(source, json.id), CODEC.bytes(value))
})

test("§11.15 a single block part becomes bytes only when it targets a blob", async () => {
  const { bytes, blob, descriptor } = blobFixture("blob behind a part")
  const { source, add } = rig(new Map([[blob, bytes]]))
  add(descriptor)
  const pin = add(msg({ role: "user", parts: [{ kind: "block", block: descriptor.id }] }, [descriptor.id]))
  assert.deepEqual(await materializePipe(source, pin.id), bytes)

  const inner = add(msg({ role: "user", parts: [{ kind: "text", text: "not a blob" }] }))
  const pinToMessage = add(msg({ role: "user", parts: [{ kind: "block", block: inner.id }] }, [inner.id]))
  await rejectsFault(materializePipe(source, pinToMessage.id), "pipe_not_materializable")
})

test("§11.15 everything else faults — never joined, never coerced", async () => {
  const { source, add } = rig()
  const two = add(
    msg({ role: "user", parts: [{ kind: "text", text: "a" }, { kind: "text", text: "b" }] }),
  )
  await rejectsFault(materializePipe(source, two.id), "pipe_not_materializable")
  const custom = add(Block.create({ type: blockTypeFrom("custom"), payload: { any: true }, provenance, parents: [] }))
  await rejectsFault(materializePipe(source, custom.id), "pipe_not_materializable")
})

test("§5.9 absent blob bytes are a storage fault, not content", async () => {
  const { descriptor } = blobFixture("gone")
  const { source, add } = rig() // bytes never stored
  add(descriptor)
  await rejectsFault(materializePipe(source, descriptor.id), "blob_bytes_missing")
})

test("§13.1 a blob or a content message projects into program bytes", async () => {
  const { bytes, blob, descriptor } = blobFixture("#!/bin/sh\necho hi")
  const { source, add } = rig(new Map([[blob, bytes]]))
  add(descriptor)
  assert.deepEqual(await projectProgramBytes(source, descriptor.id), bytes)

  const fenced = add(
    msg({
      role: "assistant",
      parts: [{ kind: "text", text: "prose\n```sh\n#!/bin/sh\necho fenced\n```\nmore prose" }],
    }),
  )
  assert.deepEqual(await projectProgramBytes(source, fenced.id), utf8.encode("#!/bin/sh\necho fenced"))
})

test("§13.1 a block neither domain can project faults instead of being coerced", async () => {
  const { source, add } = rig()
  const call = add(msg({ role: "tool_call", tool: "sys_read", input: {}, targets: {} }))
  await rejectsFault(projectProgramBytes(source, call.id), "program_invalid")
  const prose = add(msg({ role: "user", parts: [{ kind: "text", text: "no shebang here" }] }))
  await rejectsFault(projectProgramBytes(source, prose.id), "program_invalid")
})

test("§13.2 multiple or unterminated fences fault the route — a plain prose fence stays content", async () => {
  const { source, add } = rig()
  const read = (id: Block["id"]) => source.block(id)
  const unterminated = add(msg({ role: "user", parts: [{ kind: "text", text: "prose\n```\n#!/bin/sh\necho hi" }] }))
  assert.throws(
    () => routeOf(read, unterminated.id),
    (e: unknown) => isFault(e) && e.fault.code === "program_fence_unterminated",
  )
  const multiple = add(
    msg({ role: "user", parts: [{ kind: "text", text: "```\n#!/bin/a\n```\ntext\n```\n#!/bin/b\n```" }] }),
  )
  assert.throws(
    () => routeOf(read, multiple.id),
    (e: unknown) => isFault(e) && e.fault.code === "program_fence_multiple",
  )
  // the plain not-a-program shapes are content, never a refused prompt
  const example = add(msg({ role: "user", parts: [{ kind: "text", text: "docs\n```\nplain example\n```\nmore" }] }))
  assert.equal(routeOf(read, example.id), "model")
  const prose = add(msg({ role: "user", parts: [{ kind: "text", text: "no shebang here" }] }))
  assert.equal(routeOf(read, prose.id), "model")
})
