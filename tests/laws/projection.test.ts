import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { Bytes } from "../../core/codec.ts"
import { CODEC } from "../../core/codec.ts"
import { blockTypeFrom } from "../../core/names.ts"
import { isFault } from "../../core/fault.ts"
import { materializePipe, projectProgram, routeOf } from "../../machine/projection.ts"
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
  assert.deepEqual(await projectProgram(source, descriptor.id), { bytes, mediaType: "text/plain" })

  const fenced = add(
    msg({
      role: "assistant",
      parts: [{ kind: "text", text: "prose\n```sh\n#!/bin/sh\necho fenced\n```\nmore prose" }],
    }),
  )
  assert.deepEqual(await projectProgram(source, fenced.id), { bytes: utf8.encode("#!/bin/sh\necho fenced") })
})

test("§13.1 a block neither domain can project faults instead of being coerced", async () => {
  const { source, add } = rig()
  const call = add(msg({ role: "tool_call", tool: "sys_load", input: {}, targets: {} }))
  await rejectsFault(projectProgram(source, call.id), "program_invalid")
  const prose = add(msg({ role: "user", parts: [{ kind: "text", text: "no shebang here" }] }))
  await rejectsFault(projectProgram(source, prose.id), "program_invalid")
})

test("§13.2 multiple or unterminated fences fault the route — a plain prose fence stays content", async () => {
  const { source, add } = rig()
  const unterminated = add(msg({ role: "user", parts: [{ kind: "text", text: "prose\n```\n#!/bin/sh\necho hi" }] }))
  await rejectsFault(routeOf(source, unterminated.id), "program_fence_unterminated")
  const multiple = add(
    msg({ role: "user", parts: [{ kind: "text", text: "```\n#!/bin/a\n```\ntext\n```\n#!/bin/b\n```" }] }),
  )
  await rejectsFault(routeOf(source, multiple.id), "program_fence_multiple")
  // the plain not-a-program shapes are content, never a refused prompt
  const example = add(msg({ role: "user", parts: [{ kind: "text", text: "docs\n```\nplain example\n```\nmore" }] }))
  assert.equal(await routeOf(source, example.id), "model")
  const prose = add(msg({ role: "user", parts: [{ kind: "text", text: "no shebang here" }] }))
  assert.equal(await routeOf(source, prose.id), "model")
})

test("§13.1/§3.7 the bytes decide a blob's route: #! is a program, UTF-8 prose is a prompt, a binary is the Computer's", async () => {
  const program = blobFixture("#!/bin/sh\necho hi")
  const prose = blobFixture("You are a research agent. Investigate the topic step by step.")
  const binaryBytes = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0xff, 0xfe])
  const binaryBlob = CODEC.blobId(binaryBytes)
  const binary = Block.create({
    type: blockTypeFrom("blob"),
    payload: { blob: binaryBlob, mediaType: "application/octet-stream", size: binaryBytes.byteLength },
    provenance,
    parents: [],
  })
  const { source, add } = rig(
    new Map([
      [program.blob, program.bytes],
      [prose.blob, prose.bytes],
      [binaryBlob, binaryBytes],
    ]),
  )
  add(program.descriptor)
  add(prose.descriptor)
  add(binary)
  assert.equal(await routeOf(source, program.descriptor.id), "computer")
  // a live blob-bodied prompt tool died program_not_executable because
  // the old reader routed by CONTAINER — the file-authored prompt (§21)
  // is content, wherever its bytes live
  assert.equal(await routeOf(source, prose.descriptor.id), "model")
  assert.equal(await routeOf(source, binary.id), "computer")
})
