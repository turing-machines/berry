import assert from "node:assert/strict"
import { addressLabel } from "../model.ts"
import { blockPayload } from "../scripts/eval-value.ts"
import test from "node:test"
import { responsesInput } from "../adapters/models/responses/responses-codec.ts"
import { ResponsesModel } from "../adapters/models/responses/responses-model.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { Block, edgeSet } from "../memory/block.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { BerryServer } from "../server/server.ts"
import { mediaParts, MessageMedia } from "../server/media.ts"
import type { WireContext, WireMessage } from "../server/wire.ts"
import { displayParts } from "../clients/app/src/message-parts.ts"
import { publishedFiles, resolveFile } from "../utils/markdown.ts"
import { buildMarkdown } from "../clients/app/src/markdown.ts"
import { appendContent, appendEvent } from "../processor/record.ts"
import { appendValue } from "../processor/invocation.ts"
import type { Memory } from "../memory/memory.ts"
import type { Context } from "../model.ts"
import { Processor } from "../processor/processor.ts"
import { decodeContent, readEvent } from "../processor/record.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { encodeJson } from "../utils/json.ts"
import { inputContent } from "../server/input.ts"
import { playbackType, fileMediaType } from "../utils/media.ts"
import { fileText } from "../clients/app/src/file-preview.ts"

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values)
const processorOptions = Object.freeze({ resultBytes: 1_000_000 })
const argument = (memory: Memory) => memory.append(encodeJson({}), [])
const descriptor = (memory: Memory, name: string, system: string, tools: readonly ReturnType<Memory["append"]>[] = []) => {
  const text = memory.append(new TextEncoder().encode(system), [])
  const edges = edgeSet([text, ...tools])
  return memory.append(contextDescriptorData(
    { name, description: name, parameters: { type: "object" } },
    edges.findIndex((edge) => edge.equals(text)),
  ), edges)
}

test("Processor records binary data as a leaf and projects its use-site media type", () => {
  const memory = volatileMemory()
  const target = descriptor(memory, "root", "SYSTEM")
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(target, argument(memory))
  const input = processor.input(origin, [
    { kind: "text", text: "inspect" },
    { kind: "data", data: bytes(0, 1, 2, 255), mediaType: "image/png" },
  ])
  const inputEvent = readEvent(memory, input)
  assert.equal(inputEvent.kind, "input")
  const recorded = inputEvent.kind === "input" ? inputEvent.content[1] : undefined
  assert.equal(recorded?.kind, "data")
  assert.ok(recorded?.kind === "data")
  assert.deepEqual(memory.get(recorded.address)?.data(), bytes(0, 1, 2, 255))
  assert.deepEqual(memory.get(recorded.address)?.edges, [])

  const projected = processor.compile(input).messages[1]
  assert.equal(projected?.role, "user")
  const data = projected?.role === "user" ? projected.content[1] : undefined
  assert.deepEqual(data, { kind: "data", address: recorded.address.toString(), data: bytes(0, 1, 2, 255), mediaType: "image/png" })
  assert.throws(() => processor.input(input, [{ kind: "data", data: bytes(1), mediaType: "Image/PNG" }]), /invalid media type/)
})

test("Processor stores binary model output in the same algebra", () => {
  const memory = volatileMemory()
  const target = descriptor(memory, "root", "SYSTEM")
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(target, argument(memory))
  const output = processor.step(processor.state(origin), {
    items: [{ kind: "text", text: "Listen" }, { kind: "data", data: bytes(9, 8, 7), mediaType: "audio/mpeg" }],
    finishReason: "stop",
  })
  const event = readEvent(memory, output)
  assert.equal(event.kind, "return")
  const data = event.kind === "return" ? decodeContent(memory.get(event.value)!)[1] : undefined
  assert.ok(data?.kind === "data")
  assert.deepEqual(memory.get(data.address)?.data(), bytes(9, 8, 7))
  assert.ok(!memory.get(output)!.edges.some(edge => edge.equals(data.address)), "media dependencies belong to the content value")
  assert.deepEqual(processor.compile(output).messages.at(-1)?.content, [
    { kind: "text", text: "Listen" },
    { kind: "data", address: data.address.toString(), data: bytes(9, 8, 7), mediaType: "audio/mpeg" },
  ])
  assert.equal(processor.status(output), "terminal")
  const restored = volatileMemory()
  const restoredHead = importBundle(restored, exportBundle(memory, output))
  const restoredEvent = readEvent(restored, restoredHead)
  const restoredData = restoredEvent.kind === "return" ? decodeContent(restored.get(restoredEvent.value)!)[1] : undefined
  assert.ok(restoredData?.kind === "data")
  assert.deepEqual(restored.get(restoredData.address)?.data(), bytes(9, 8, 7))
  const cold = new Processor(restored, processorOptions)
  assert.deepEqual(cold.compile(restoredHead), processor.compile(output))
  assert.deepEqual(cold.compile(cold.input(restoredHead, [{ kind: "text", text: "continue" }])).messages.slice(0, -1), processor.compile(output).messages)
})

test("context completion preserves binary output in its machine event", () => {
  const memory = volatileMemory()
  const childSystem = descriptor(memory, "child", "CHILD")
  const rootSystem = descriptor(memory, "root", "ROOT", [childSystem])
  const processor = new Processor(memory, processorOptions)
  const origin = processor.origin(rootSystem, argument(memory))
  const caller = processor.step(processor.state(origin), {
    items: [{ kind: "call", tool: "child", arguments: {} }],
    finishReason: "tool",
  })
  const waiting = processor.state(caller)
  const frame = waiting.children[0]?.head
  assert.ok(frame !== undefined)
  const child = processor.step(processor.state(frame), { items: [{ kind: "data", data: bytes(4, 5, 6), mediaType: "image/png" }], finishReason: "stop" })
  const selected = processor.select(caller, child)
  const joined = processor.join(selected, child)
  const result = processor.compile(joined).messages.at(-1)
  assert.equal(result?.role, "user")
  assert.ok(result?.role === "user" && "source" in result && result.source === "machine")
  const part = result.content.find(part => part.kind === "data")
  assert.ok(part?.kind === "data")
  assert.deepEqual(part.data, bytes(4, 5, 6))
})

test("unsupported audio and video remain addressed references on an OpenAI Responses transport", () => {
  const context: Context = {
    request: "request",
    system: "SYSTEM",
    messages: [
      { role: "user", content: [{ kind: "text", text: `Execute this invocation using your instructions. The argument is empty: the work is stated in the messages that follow.` }] },
      { role: "user", content: [
        { kind: "text", text: "inspect" },
        { kind: "data", address: "1".repeat(64), data: bytes(1, 2), mediaType: "image/png" },
        { kind: "data", address: "2".repeat(64), data: bytes(3, 4), mediaType: "audio/mpeg" },
        { kind: "data", address: "3".repeat(64), data: bytes(5, 6), mediaType: "video/mp4" },
      ] },
    ],
    tools: [],
    addresses: [],
  }
  const projected = responsesInput(context)
  const openai = projected[1] as Readonly<{ content: readonly unknown[] }>
  assert.ok(!openai.content.some(part => (part as { type?: string }).type === "input_file"))
  assert.match(JSON.stringify(openai.content), /does not accept native video input/)
  assert.match(JSON.stringify(openai.content), /does not accept native audio input/)

})

test("native tool results retain call provenance and do not reinterpret textual JSON", () => {
  const address = "1".repeat(64)
  const context: Context = {
    request: "frame",
    system: "SYSTEM",
    messages: [
      { role: "user", content: [{ kind: "text", text: "Execute this invocation using your instructions. The argument is empty: the work is stated in the messages that follow." }] },
      { role: "assistant", content: [], calls: [
        { id: "request:0", tool: "first", args: {} },
        { id: "request:1", tool: "second", args: {} },
      ] },
      { role: "tool", call: "request:1", address: `sha256:${address}`, content: [
        { kind: "data", address, mediaType: "application/json", data: encodeJson({ total: 14, results: [1, 4, 9] }) },
      ] },
      { role: "tool", call: "request:0", address: `sha256:${"2".repeat(64)}`, content: [{ kind: "text", text: "{\"total\":14}" }] },
    ],
    tools: [], addresses: [],
  }
  const wire = responsesInput(context)
  const structured = wire[3]
  const textual = wire[4]
  assert.ok(structured?.type === "function_call_output" && Array.isArray(structured.output))
  assert.ok(textual?.type === "function_call_output" && typeof textual.output === "string")
  assert.equal(structured.call_id, "call_1")
  assert.equal(textual.call_id, "call_0")
  assert.deepEqual(structured.output, [
    { type: "input_text", text: addressLabel(`sha256:${address}`) },
    { type: "input_text", text: addressLabel(`sha256:${address}`) },
    { type: "input_text", text: "application/json" },
    { type: "input_text", text: '{"results":[1,4,9],"total":14}' },
  ])
  assert.equal(blockPayload(textual.output), "{\"total\":14}")
})

test("OpenRouter adapter owns its audio and video extensions", async () => {
  let body: Readonly<Record<string, unknown>> | undefined
  const fetch = (async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    body = JSON.parse(String(init?.body)) as Readonly<Record<string, unknown>>
    return new Response(JSON.stringify({ status: "completed", output: [
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "done" }] },
      { type: "image_generation_call", result: "data:image/webp;base64,CQg=" },
    ] }), { headers: { "content-type": "application/json" } })
  }) as typeof globalThis.fetch
  const model = new ResponsesModel({ provider: "openrouter", modalities: { input: ["text", "image", "audio", "video"], output: ["text", "image"] }, maxRequestBytes: 8 * 1024 * 1024, key: "key", model: "fixture", maxOutput: 8, maxAttempts: 1, timeoutMs: 1000, fetch })
  const generation = await model.generate({
    request: "request",
    system: "SYSTEM",
    messages: [
      { role: "user", content: [{ kind: "text", text: `Execute this invocation using your instructions. The argument is empty: the work is stated in the messages that follow.` }] },
      { role: "user", content: [
        { kind: "data", address: "3".repeat(64), data: bytes(5, 6), mediaType: "video/mp4" },
        { kind: "data", address: "4".repeat(64), data: bytes(7, 8), mediaType: "audio/x-wav" },
      ] },
    ],
    tools: [],
    addresses: [],
  })
  const messages = body?.["input"] as readonly Readonly<{ content: unknown }>[]
  assert.deepEqual(messages[1]?.content, [
    { type: "input_text", text: addressLabel(`sha256:${"3".repeat(64)}`) },
    { type: "input_text", text: "video/mp4" },
    { type: "input_video", video_url: "data:video/mp4;base64,BQY=" },
    { type: "input_text", text: addressLabel(`sha256:${"4".repeat(64)}`) },
    { type: "input_text", text: "audio/x-wav" },
    { type: "input_audio", input_audio: { data: "Bwg=", format: "wav" } },
  ])
  assert.deepEqual({ items: generation.items, finishReason: generation.finishReason }, {
    items: [{ kind: "text", text: "done" }, { kind: "data", data: bytes(9, 8), mediaType: "image/webp" }],
    finishReason: "stop",
  })
})

test("OpenRouter retries its transient no-endpoints routing failure", async () => {
  let requests = 0
  const fetch = (async (): Promise<Response> => {
    requests += 1
    if (requests === 1) return new Response(JSON.stringify({ error: { message: "No endpoints found for fixture." } }), { status: 404, headers: { "content-type": "application/json" } })
    return new Response(JSON.stringify({ status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "recovered" }] }] }), { headers: { "content-type": "application/json" } })
  }) as typeof globalThis.fetch
  const model = new ResponsesModel({ provider: "openrouter", maxRequestBytes: 8 * 1024 * 1024, key: "key", model: "fixture", maxOutput: 8, maxAttempts: 2, timeoutMs: 1000, patienceMs: 10_000, fetch })

  const generation = await model.generate({
    request: "request",
    system: "SYSTEM",
    messages: [{ role: "user", content: [{ kind: "text", text: `Execute this invocation using your instructions. The argument is empty: the work is stated in the messages that follow.` }] }],
    tools: [],
    addresses: [],
  })

  assert.equal(requests, 2)
  assert.deepEqual(generation.items, [{ kind: "text", text: "recovered" }])
  assert.equal(generation.finishReason, "stop")
})

test("server boundary decodes attachment base64 only at ingress", () => {
  assert.deepEqual(inputContent([
    { kind: "text", text: "inspect" },
    { kind: "data", data: "AAEC/w==", mediaType: "image/png" },
  ]), [
    { kind: "text", text: "inspect" },
    { kind: "data", data: bytes(0, 1, 2, 255), mediaType: "image/png" },
  ])
  assert.throws(() => inputContent([{ kind: "data", data: "A", mediaType: "image/png" }]), /canonical base64/)
})

test("Glass receives all standing attachments and the model sees the whole album they arrived as", async t => {
  const memory = volatileMemory()
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10000,
    model: () => ({ generate: async () => ({ items: [{ kind: "text", text: "done" }], finishReason: "stop" }) }) })
  await machine.start(exportBundle(memory, descriptor(memory, "root", "SYSTEM")), argument(memory))
  await machine.input([1, 2, 3].map(value => ({ kind: "data" as const, data: bytes(value), mediaType: "image/png" })))
  const world = new World(machine, { maxSteps: 4 })
  const server = new BerryServer({ world })
  t.after(async () => { await server.close(); await world.shutdown() })
  await server.listen(0)
  const base = `http://127.0.0.1:${server.address()!.port}`
  const before = world.compile()
  assert.equal(before.messages.flatMap(message => message.content).filter(part => part.kind === "data").length, 3, "an album attached together rides whole")
  const response = await fetch(`${base}/compile`)
  assert.equal(response.status, 200)
  const context = await response.json() as WireContext
  const message = context.messages[1]!
  assert.equal(message.media?.length, 3)
  assert.equal(message.content.filter(part => part.kind === "data").length, 3)
  const shown = displayParts(message).filter(part => part.kind === "data")
  assert.equal(shown.length, 3, "native parts and display metadata must not duplicate an attachment")
  for (const part of shown) {
    const data = await fetch(`${base}/data?address=${part.address}`)
    assert.equal(data.status, 200)
    assert.equal((await data.arrayBuffer()).byteLength, 1)
  }
  const download = await fetch(`${base}/data?address=${shown[0]!.address}&filename=${encodeURIComponent("résultats.csv")}`)
  assert.equal(download.status, 200)
  assert.equal(download.headers.get("content-disposition"), "attachment; filename*=UTF-8''r%C3%A9sultats.csv")
  assert.equal((await download.arrayBuffer()).byteLength, 1)
  for (const name of ["../bad", "bad\r\nHeader:value", ""]) assert.equal((await fetch(`${base}/data?address=${shown[0]!.address}&filename=${encodeURIComponent(name)}`)).status, 400)
  assert.deepEqual(world.compile(), before, "display must neither mutate history nor change the model context")
})

test("immutable media supports playback, seeking and downloads without changing graph state", async t => {
  const memory = volatileMemory()
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10000,
    model: () => ({ generate: async () => ({ items: [], finishReason: "stop" }) }) })
  await machine.start(exportBundle(memory, descriptor(memory, "root", "SYSTEM")), argument(memory))
  const wav = new Uint8Array(64)
  wav.set(new TextEncoder().encode("RIFF")); wav.set(new TextEncoder().encode("WAVE"), 8)
  const address = memory.append(wav, [])
  const html = memory.append(new TextEncoder().encode("<html><script>alert(1)</script></html>"), [])
  const world = new World(machine, { maxSteps: 4 })
  const server = new BerryServer({ world })
  t.after(async () => { await server.close(); await world.shutdown() })
  await server.listen(0)
  const base = `http://127.0.0.1:${server.address()!.port}/data?address=`
  const before = world.compile()
  const head = await fetch(base + address, { method: "HEAD" })
  assert.equal(head.headers.get("content-type"), "audio/wav")
  assert.equal(head.headers.get("content-length"), "64")
  assert.equal(head.headers.get("accept-ranges"), "bytes")
  assert.equal((await head.arrayBuffer()).byteLength, 0)
  for (const [range, start, end] of [["bytes=0-3", 0, 3], ["bytes=8-", 8, 63], ["bytes=-4", 60, 63], ["bytes=60-99", 60, 63]] as const) {
    const response = await fetch(base + address, { headers: { range } })
    assert.equal(response.status, 206)
    assert.equal(response.headers.get("content-range"), `bytes ${start}-${end}/64`)
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), wav.subarray(start, end + 1))
  }
  for (const range of ["bytes=64-", "bytes=-0", "bytes=10-9"]) {
    const response = await fetch(base + address, { headers: { range } })
    assert.equal(response.status, 416)
    assert.equal(response.headers.get("content-range"), "bytes */64")
    assert.equal((await response.arrayBuffer()).byteLength, 0)
  }
  for (const headers of [{ range: "bytes=0-3,8-11" }, { range: "nonsense" }, { range: "bytes=8-", "if-range": '"old"' }]) {
    const response = await fetch(base + address, { headers })
    assert.equal(response.status, 200)
    assert.equal((await response.arrayBuffer()).byteLength, 64)
  }
  const executable = await fetch(base + html + "&filename=video.mp4")
  assert.equal(executable.headers.get("content-type"), "application/octet-stream", "a filename cannot authorize executable content")
  assert.deepEqual(world.compile(), before)
})

test("playback signatures and file hints identify audio and video without promoting arbitrary text", () => {
  const encode = (value: string) => new TextEncoder().encode(value)
  assert.equal(playbackType(encode("ID3audio")), "audio/mpeg")
  assert.equal(playbackType(encode("fLaCaudio")), "audio/flac")
  assert.equal(playbackType(encode("OggSaudio")), "application/ogg")
  assert.equal(playbackType(encode("0000ftypM4A ")), "audio/mp4")
  assert.equal(playbackType(encode("0000ftypisom")), "video/mp4")
  assert.equal(playbackType(encode("<html>ftypisom")), undefined)
  assert.equal(fileMediaType(encode("OggSaudio"), "voice.opus"), "audio/ogg")
  assert.equal(fileMediaType(new Uint8Array(), "voice.m4a"), "audio/mp4")
})

test("message file publication binds observed versions, never future files or live paths", () => {
  const memory = volatileMemory()
  const file1 = memory.append(new TextEncoder().encode("first version"), [])
  const file2 = memory.append(new TextEncoder().encode("second version"), [])
  const args = appendValue(memory, { path: "/workspace/report.csv" })
  const written = appendValue(memory, { file: `sha256:${file1}`, path: "/workspace/report.csv", bytes: 13 })
  const message = (text: string): WireMessage => ({ role: "assistant", address: appendContent(memory, [{ kind: "text", text }]).toString(), content: [{ kind: "text", text }] })
  const requests = new Map<string, string>()
  const invoke = (name: string, tool: string): WireMessage => {
    const target = appendValue(memory, { name: tool })
    const request = appendEvent(memory, { kind: "output", predecessor: file1, items: [{ kind: "invoke", tool: target, argument: args }] })
    const id = `${request}:0`
    requests.set(name, id)
    return { role: "assistant", content: [], calls: [{ id, tool, args: { path: "wrong-window-path" }, argument: `sha256:${args.toString().slice(0, 12)}` }] }
  }
  const result = (id: string, address: string): WireMessage => ({ role: "tool", call: requests.get(id)!, address, content: [] })
  const messages = [message("`/workspace/report.csv`"), invoke("write", "write_file"), result("write", written.toString()), message("[report.csv](report.csv)"), invoke("read", "read_file"), result("read", file2.toString()), message("`/workspace/report.csv`"), message(`[old.csv](sha256:${file1})`)]
  const reader = new MessageMedia({ read: address => memory.get(address) })
  const projected = reader.project(messages)
  assert.equal(projected[0]?.files, undefined, "a future file cannot attach to earlier speech")
  assert.equal(projected[3]?.files?.[0]?.address, file1.toString())
  assert.equal(projected[6]?.files?.[0]?.address, file2.toString())
  assert.equal(projected[7]?.files?.[0]?.address, file1.toString(), "an explicit graph edge survives replacement of the path")
  assert.equal(projected[3]?.files?.[0]?.name, "report.csv")
  assert.equal(projected[3]?.files?.[0]?.mediaType, "text/csv")
  assert.equal(projected[3]?.media, undefined, "available files are not native message attachments")
  assert.deepEqual(reader.project(messages), projected, "replay is derived and repeatable")
  assert.ok(messages.every(message => message.files === undefined), "wire input is not mutated")
})

test("Markdown publishes addressed images inline and links files once without external image fetches", () => {
  const image = { address: "a".repeat(64), mediaType: "image/png", path: "/workspace/plot.png", name: "plot.png", uri: "https://berry.test/data?address=" + "a".repeat(64) }
  const file = { address: "b".repeat(64), mediaType: "text/csv", path: "/workspace/scores.csv", name: "scores.csv", uri: "https://berry.test/data?address=" + "b".repeat(64) }
  const files = [image, file]
  const markdown = buildMarkdown(() => "")
  const media = { resolve: (target: string) => resolveFile(target, files), inline: new Set<string>(), linked: new Set<string>() }
  const html = markdown.render(`Before\n\n![Plot](sha256:${image.address.slice(0, 12)})\n\nAfter\n\n[plot.png](plot.png)\n\n\`/workspace/scores.csv\`\n\n[scores.csv](sha256:${file.address})\n\n![remote](https://tracker.invalid/a.png)\n\n![missing](attachment://other.png)\n\n\`not-a-file\``, media)
  assert.equal((html.match(/<img /g) ?? []).length, 1)
  assert.ok(html.indexOf("Before") < html.indexOf("<img") && html.indexOf("<img") < html.indexOf("After"))
  assert.deepEqual([...media.inline], [image.address])
  assert.deepEqual([...media.linked].filter(address => !media.inline.has(address)), [file.address])
  assert.doesNotMatch(html, /src="https:\/\/tracker|src="attachment:/)
  assert.match(html, /data-media="b{64}"/)
  assert.equal(publishedFiles(`[scores.csv](sha256:${file.address})`, files)[0]?.name, "scores.csv")
  const code = { ...media, inline: new Set<string>(), linked: new Set<string>() }
  markdown.render('```md\n![plot](plot.png)\n```', code)
  assert.equal(code.inline.size, 0, "code fences cannot publish images")
  const other = { ...image, address: "c".repeat(64), path: "/archive/plot.png" }
  assert.equal(resolveFile("plot.png", [image, other]), undefined)
  assert.equal(resolveFile("/workspace/plot.png", [image, other]), image)
  for (const path of ["../plot.png", "file:///workspace/plot.png", "attachment://plot.png", "%zz"]) assert.equal(resolveFile(path, files), undefined)
})

test("named stored values publish readable documents; bookkeeping addresses do not publish attachments", () => {
  const memory = volatileMemory()
  const report = "# Findings\n\nUseful answer.\n\n- First finding\n- Second finding"
  const value = appendValue(memory, report)
  const receipt = appendValue(memory, { delivered: true })
  const text = `The result is ready. [Research report](sha256:${value}). Receipt: \`sha256:${receipt}\`.`
  const address = appendContent(memory, [{ kind: "text", text }])
  const [message] = new MessageMedia({ read: address => memory.get(address) }).project([{ role: "assistant" as const, address: address.toString(), content: [{ kind: "text" as const, text }] } as WireMessage])
  const files = message!.files!.map(part => { assert.equal(part.kind, "data"); return { ...part as Extract<typeof part, { kind: "data" }>, uri: "https://berry.test/data" } })
  const media = { resolve: (target: string) => resolveFile(target, files), inline: new Set<string>(), linked: new Set<string>() }
  const html = buildMarkdown(() => "").render(text, media)
  assert.deepEqual([...media.linked], [value.toString()])
  assert.equal(publishedFiles(text, files)[0]?.name, "Research report")
  assert.match(html, /Research report<\/a>/)
  const document = files.find(file => file.address === value.toString())!
  assert.equal(document.mediaType, "application/json")
  assert.deepEqual(fileText(memory.get(value)!.data(), document.mediaType, false), { text: report, prose: true })
  assert.equal(new TextDecoder().decode(memory.get(value)!.data()), JSON.stringify(report), "display never rewrites the stored bytes")
})

test("document display preserves structured values, partial reads and literal escapes without granting execution", () => {
  const encode = (text: string) => new TextEncoder().encode(text)
  assert.equal(fileMediaType(encode('"# Report\\n\\nText"')), "application/json")
  assert.equal(fileMediaType(encode("Readable unnamed text")), "text/plain")
  assert.equal(fileMediaType(bytes(0, 1, 2)), "application/octet-stream")
  assert.equal(fileMediaType(bytes(0xff, 0xfe)), "application/octet-stream")
  assert.deepEqual(fileText(encode('{"count":2}'), "application/json", false), { text: '{\n  "count": 2\n}', prose: false })
  for (const truncated of [false, true]) assert.deepEqual(fileText(encode('"incomplete'), "application/json", truncated), { text: '"incomplete', prose: false })
  assert.deepEqual(fileText(encode(JSON.stringify("literal \\n stays literal")), "application/json", false), { text: "literal \\n stays literal", prose: true })
  const markdown = buildMarkdown(() => "")
  const document = fileText(encode(JSON.stringify('# Result\n\n<script>alert(1)</script>\n\n![tracker](https://tracker.invalid/image)\n\n[app](screen:sha256:' + "a".repeat(64) + ')')), "application/json", false)
  const html = markdown.render(document.text, { resolve: () => undefined, inline: new Set(), linked: new Set(), screens: false })
  assert.match(html, /<h1>Result<\/h1>/)
  assert.doesNotMatch(html, /<script|<img|data-screen=/)
})

test("tool image display reads bytes even above model limits; paths and prose grant no attachment", () => {
  const png = new Uint8Array(6 * 1024 * 1024)
  png.set([137, 80, 78, 71, 13, 10, 26, 10])
  const block = new Block(png, [])
  assert.deepEqual(mediaParts(block), [{ kind: "data", address: block.address.toString(), mediaType: "image/png" }])
  for (const text of [
    "![plot](attachment://plot.png)",
    JSON.stringify({ files: { created: [{ path: "plot.png" }] }, mediaType: "image/png" }),
    JSON.stringify([{ data: 0, mediaType: "image/png" }]),
  ]) assert.deepEqual(mediaParts(new Block(new TextEncoder().encode(text), [])), [], "only bytes or canonical Content with actual edges authorize display")
})
