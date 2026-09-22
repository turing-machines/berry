import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { RemoteMail } from "../adapters/web/remote-mail.ts"
import { decodeJson, type Json } from "../utils/json.ts"
import { validateSchema } from "../utils/schema.ts"
import { appendValue } from "../processor/invocation.ts"
import type { InputContent } from "../processor/processor.ts"
import type { InputOptions } from "../processor/record.ts"
import { Address } from "../memory/address.ts"
import type { FileValue } from "../world/files.ts"
import { arrivalContent, MailInbox, MailNotOffered, MailTool, MAIL_DEFINITION, type Arrival, type Letter, type MailPort } from "../world/mail.ts"
import type { World } from "../world/world.ts"

const arrival: Arrival = { id: "11111111-1111-4111-8111-111111111111", from: "shop@example.com", to: ["my-agent@mail.example.test"], cc: [], subject: "Your order", text: "Code 4321", messageId: "<order@example.com>", receivedAt: "2026-09-22T10:00:00.000Z",
  attachments: [{ name: "receipt.txt", mediaType: "text/plain", size: 3, data: new TextEncoder().encode("abc") }, { name: "video.mp4", mediaType: "video/mp4", size: 99_000_000 }] }
const request = Address.parse("a".repeat(64))
const silent = { info() {}, warn() {} }

const port = (overrides: Partial<MailPort> = {}): MailPort & { sent: Letter[]; acked: string[][] } => {
  const sent: Letter[] = [], acked: string[][] = []
  return { sent, acked,
    address: async () => "my-agent@mail.example.test",
    send: async letter => { sent.push(letter); return { from: "my-agent@mail.example.test" } },
    inbox: async () => [],
    ack: async ids => { acked.push([...ids]) },
    ...overrides }
}

test("the mail tool tells the machine's address and sends a letter from it with workspace files attached; without a port it refuses", async () => {
  const memory = volatileMemory()
  const files = { read: async (path: string): Promise<FileValue | undefined> => path === "out/receipt.txt" ? { kind: "file", size: 3, read: () => new TextEncoder().encode("abc") } : undefined }
  const remote = port()
  const tool = new MailTool(remote, files)
  const call = async (value: Json) => decodeJson(memory.get(await tool.execute(memory, { tool: request, argument: appendValue(memory, value), request, slot: 0 }))!.data())
  assert.deepEqual(await call({ op: "address" }), { address: "my-agent@mail.example.test" })
  const receipt = await call({ op: "send", to: ["shop@example.com"], subject: "Re: Order", text: "Thanks.", inReplyTo: "<order@example.com>", attachments: [{ path: "out/receipt.txt" }] })
  assert.deepEqual(receipt, { sent: true, from: "my-agent@mail.example.test", to: ["shop@example.com"], subject: "Re: Order", attachments: ["receipt.txt"] })
  assert.equal(remote.sent.length, 1)
  assert.deepEqual([remote.sent[0]!.to, remote.sent[0]!.inReplyTo, remote.sent[0]!.attachments?.map(attachment => [attachment.name, attachment.mediaType, new TextDecoder().decode(attachment.data)])], [["shop@example.com"], "<order@example.com>", [["receipt.txt", "text/plain", "abc"]]])
  await assert.rejects(call({ op: "send", to: ["shop@example.com"], subject: "x", text: "y", attachments: [{ path: "missing.txt" }] }), /not a file of the workspace/)
  // The schema is the law the Processor applies at admission, before any tool runs: a send without recipients, with
  // a recipient that is no address, or with a field of the other op is refused there, never inside the tool.
  validateSchema({ op: "send", to: ["shop@example.com"], subject: "x", text: "y", attachments: [{ path: "a.txt" }] }, MAIL_DEFINITION.parameters)
  validateSchema({ op: "address" }, MAIL_DEFINITION.parameters)
  for (const invalid of [{ op: "send", subject: "x", text: "y" }, { op: "send", to: ["not an address"], subject: "x", text: "y" }, { op: "address", to: ["shop@example.com"] }, { op: "send", to: [], subject: "x", text: "y" }, { op: "read" }])
    assert.throws(() => validateSchema(invalid, MAIL_DEFINITION.parameters), JSON.stringify(invalid))
  await assert.rejects(new MailTool(undefined).execute(memory, { tool: request, argument: appendValue(memory, { op: "address" }), request, slot: 0 }), MailNotOffered)
  assert.equal(MAIL_DEFINITION.name, "mail")
})

test("a letter becomes one JSON part the model reads and a named data part for each attachment that came with its bytes", () => {
  const content = arrivalContent(arrival)
  assert.equal(content.length, 2)
  const [letter, file] = content as readonly [Readonly<{ kind: "data"; data: Uint8Array; mediaType: string; name?: string }>, Readonly<{ kind: "data"; data: Uint8Array; mediaType: string; name?: string }>]
  assert.deepEqual([letter.mediaType, letter.name], ["application/json", "mail.json"])
  assert.deepEqual(decodeJson(letter.data), { mail: { id: arrival.id, from: "shop@example.com", to: ["my-agent@mail.example.test"], cc: [], subject: "Your order", text: "Code 4321", messageId: "<order@example.com>", receivedAt: "2026-09-22T10:00:00.000Z",
    attachments: [{ name: "receipt.txt", mediaType: "text/plain", size: 3, attached: true }, { name: "video.mp4", mediaType: "video/mp4", size: 99_000_000, attached: false }] } })
  assert.deepEqual([file.name, file.mediaType, new TextDecoder().decode(file.data)], ["receipt.txt", "text/plain", "abc"])
})

test("the inbox accepts each letter as root input with the sender as its origin, acknowledges it after, rests on a refused poll and ends on close or where no address is offered", async () => {
  const accepted: Readonly<{ content: InputContent; options: InputOptions }>[] = []
  const world = { accept: async (content: InputContent, options: InputOptions = {}) => { accepted.push({ content, options }); return request } } as unknown as World
  let polls = 0
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const remote = port({ inbox: async (_wait, signal) => {
    polls++
    if (polls === 1) return [arrival]
    if (polls === 2) throw new Error("cloud_mail_http_503")
    await new Promise<void>((resolve, reject) => { held.then(resolve); signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }) })
    return []
  } })
  const inbox = new MailInbox(() => world, remote, silent)
  inbox.start()
  assert.equal(inbox.active, true)
  for (let i = 0; i < 50 && accepted.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(accepted.length, 1)
  assert.deepEqual(accepted[0]!.options, { origin: { via: "mail", from: "shop@example.com" } })
  assert.equal(accepted[0]!.content.length, 2)
  assert.deepEqual(remote.acked, [[arrival.id]], "acknowledged after the durable accept")
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(polls, 2, "a refused poll rests before the next")
  await inbox.close()
  assert.equal(inbox.active, false)
  release()

  const unoffered = new MailInbox(() => world, port({ inbox: async () => { throw new MailNotOffered() } }), silent)
  unoffered.start()
  await new Promise(resolve => setTimeout(resolve, 20))
  await unoffered.close()
  assert.equal(accepted.length, 1, "a host without an address delivers nothing and the loop ends")
})

test("the remote mail port speaks the Cloud's service doors under the confined token, renders html to words, and stops asking a Cloud that offers no address", async () => {
  const calls: Readonly<{ url: string; method: string; headers: Headers; body?: string }>[] = []
  let offered = true
  const remote = new RemoteMail("http://127.0.0.1:8788/api/services", "berry_i_token", (async (url, init) => {
    const headers = new Headers(init?.headers)
    calls.push({ url: String(url), method: init?.method ?? "GET", headers, ...(typeof init?.body === "string" ? { body: init.body } : {}) })
    if (!offered) return Response.json({ error: { code: "service_not_offered" } }, { status: 404 })
    if (String(url).endsWith("/mail/address")) return Response.json({ address: "my-agent@mail.example.test" })
    if (String(url).endsWith("/mail/send")) return Response.json({ queued: true, from: "my-agent@mail.example.test" })
    if (String(url).includes("/mail/inbox?wait=")) return Response.json({ letters: [{ id: arrival.id, from: "friend@example.com", to: ["my-agent@mail.example.test"], cc: [], subject: "Hi", text: null, html: "<p>Hello <b>there</b></p>", messageId: "<hi@example.com>", inReplyTo: null, receivedAt: "2026-09-22T11:00:00.000Z",
      attachments: [{ name: "a.txt", type: "text/plain", size: 3, content: Buffer.from("abc").toString("base64") }] }] })
    if (String(url).endsWith("/mail/ack")) return Response.json({ acknowledged: 1 })
    return Response.json({ error: { code: "route_absent" } }, { status: 404 })
  }) as typeof fetch)
  assert.equal(await remote.address(), "my-agent@mail.example.test")
  assert.deepEqual(await remote.send({ to: ["shop@example.com"], subject: "Hi", text: "Hello", attachments: [{ name: "a.txt", mediaType: "text/plain", data: new TextEncoder().encode("abc") }] }, "sha256:abc:0"), { from: "my-agent@mail.example.test" })
  const sent = calls[1]!
  assert.deepEqual([sent.url, sent.method, sent.headers.get("authorization"), sent.headers.get("idempotency-key")], ["http://127.0.0.1:8788/api/services/mail/send", "POST", "Bearer berry_i_token", "sha256:abc:0"])
  assert.deepEqual(JSON.parse(sent.body!), { to: ["shop@example.com"], subject: "Hi", text: "Hello", attachments: [{ filename: "a.txt", contentType: "text/plain", content: "YWJj" }] })
  const letters = await remote.inbox(120)
  assert.equal(calls[2]!.url, "http://127.0.0.1:8788/api/services/mail/inbox?wait=25", "the wait is bounded by the host's law")
  assert.deepEqual([letters[0]!.text, letters[0]!.inReplyTo, letters[0]!.attachments[0]!.name, new TextDecoder().decode(letters[0]!.attachments[0]!.data)], ["Hello there", undefined, "a.txt", "abc"])
  await remote.ack([arrival.id])
  assert.deepEqual(JSON.parse(calls[3]!.body!), { ids: [arrival.id] })
  offered = false
  await assert.rejects(remote.address(), MailNotOffered)
  await assert.rejects(remote.inbox(0), MailNotOffered)
  assert.equal(calls.length, 5, "after the Cloud said the door is not offered, nothing more is asked")
})
