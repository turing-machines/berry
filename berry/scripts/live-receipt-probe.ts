/** How often the live voice speaks again after a task's receipt, under the voice seed's own words: the ask is spoken
 * as sound (synthesized once and cached), the voice calls `task`, the receipt is returned, and what it says then is
 * counted. A call that says "on it" twice is this probe's failure. Needs GEMINI_API_KEY.
 *   node scripts/live-receipt-probe.ts [runs]      ASKS="first ask|second ask" speaks other asks, in any language */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import { GoogleGenAI, Modality } from "@google/genai"
import { Environment } from "../utils/env.ts"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import type { Context, LiveSession } from "../model.ts"
import { loadCatalog } from "./eval-catalog.ts"
const environment = new Environment(process.env)
environment.load(fileURLToPath(new URL("../../.env", import.meta.url)))
const catalog = loadCatalog(environment.snapshot())
const factory = new ModelFactory({ catalog, authority: () => ({ environment: environment.snapshot() }), maxAttempts: 1, maxRequestBytes: 262144, timeoutMs: 30_000, fetch: globalThis.fetch })
const seed = readFileSync(fileURLToPath(new URL("../seed/voice/voice.md", import.meta.url)), "utf8").split("\n---\n").slice(1).join("\n---\n")
const task = { name: "task", description: "Work for the person, run as a session of its own: call with the request in their words; the receipt names the session.", parameters: { type: "object", additionalProperties: false, required: ["request"], properties: { request: { type: "string" } } } }
const asks = (process.env.ASKS ?? "Find the latest news about AI agents.|Launch a website in the style of Blade Runner 2049.|Find me a hotel in Lisbon for the weekend.|Check the weather in Porto tomorrow.|Compare three laptops under 1500 euros.").split("|").map(ask => ask.trim()).filter(Boolean)
const ai = new GoogleGenAI({ apiKey: environment.get("GEMINI_API_KEY")! })
async function speech(text: string): Promise<Uint8Array> {
  const cache = `${process.env.SPEECH_CACHE ?? tmpdir()}/berry-ask-${Buffer.from(text).toString("hex").slice(0, 32)}.pcm`
  if (existsSync(cache)) return new Uint8Array(readFileSync(cache))
  const response = await ai.models.generateContent({ model: "gemini-2.5-flash-preview-tts", contents: [{ role: "user", parts: [{ text }] }],
    config: { responseModalities: [Modality.AUDIO], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } } } } })
  const part = response.candidates?.[0]?.content?.parts?.find(p => p.inlineData?.data)
  if (!part?.inlineData?.data) throw new Error("no audio from TTS")
  const pcm24 = new Int16Array(Buffer.from(part.inlineData.data, "base64").buffer.slice(0))
  const out = new Int16Array(Math.floor(pcm24.length * 2 / 3))
  for (let i = 0; i < out.length; i++) { const x = i * 1.5, j = Math.floor(x), f = x - j; out[i] = Math.round((pcm24[j] ?? 0) * (1 - f) + (pcm24[j + 1] ?? pcm24[j] ?? 0) * f) }
  writeFileSync(cache, new Uint8Array(out.buffer))
  return new Uint8Array(out.buffer)
}
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const runs = Number(process.argv[2] ?? 5)
let again = 0, withCall = 0, twice = 0, done = 0
for (let n = 0; n < runs; n++) {
  let session: LiveSession | undefined
  try {
    const ask = asks[n % asks.length]!
    const pcm = await speech(ask)
    const heard: string[] = []
    const open: Context = { request: `receipt-${n}`, system: seed, messages: [], tools: [task as never], addresses: [] }
    session = await factory.openLive("gemini-live", { context: open, maxDurationMs: 90_000, onInput: text => { heard.push(text); return `heard-${n}-${heard.length}` }, onEvent: () => {} }, { maxOutput: 8192 })
    // The ask as sound, in real time, then silence so the provider's own activity detection closes the turn.
    for (let at = 0; at < pcm.length; at += 3200) { session.input(pcm.subarray(at, Math.min(pcm.length, at + 3200))); await sleep(100) }
    const silence = new Uint8Array(3200)
    for (let k = 0; k < 25 && heard.length === 0; k++) { session.input(silence); await sleep(100) }
    for (let k = 0; k < 60 && heard.length === 0; k++) { session.input(silence); await sleep(100) }
    if (heard.length === 0) { console.log(n, "nothing heard"); continue }
    const first: Context = { ...open, messages: [{ role: "user", address: `heard-${n}-1`, event: `heard-${n}-1`, content: [{ kind: "text", text: heard[0]! }] }] as never }
    const called = await session.generate(first)
    const call = called.items.find(item => item.kind === "call")
    const before = called.items.filter(item => item.kind === "text").map(item => item.kind === "text" ? item.text : "").join("")
    if (call === undefined || call.kind !== "call") { console.log(n, "no call:", before.slice(0, 80)); continue }
    withCall += before.trim() === "" ? 0 : 1
    const second: Context = { ...first, messages: [...first.messages,
      { role: "assistant", address: `req-${n}`, content: before === "" ? [] : [{ kind: "text", text: before }], calls: [{ id: "berry:0", tool: "task", args: call.arguments }], ...(called.continuation === undefined ? {} : { continuation: { ...called.continuation, address: `cont-${n}` } }) },
      { role: "tool", call: "berry:0", address: `receipt-${n}`, content: [{ kind: "text", text: JSON.stringify({ sessid: "sha256:8fa84eb0cff694f9be7b1331c0f70bb75923d623fc7cd319bc588c1f59deba6c" }) }] }] as never }
    // A receipt that takes its time, as a task's does while the machine routes the request: RECEIPT_DELAY_MS.
    await sleep(Number(process.env.RECEIPT_DELAY_MS ?? 0))
    const after = await session.generate(second)
    const said = after.items.filter(item => item.kind === "text").map(item => item.kind === "text" ? item.text : "").join("")
    done++
    if (said.trim() !== "") again++
    if (said.trim() !== "" && before.trim() !== "") twice++
    console.log(n, "| with the call:", JSON.stringify(before.slice(0, 70)), "| after the receipt:", JSON.stringify(said.slice(0, 90)))
  } catch (error) { console.log(n, "error", String(error instanceof Error ? error.message : error).slice(0, 160)) } finally { session?.close() }
}
console.log(JSON.stringify({ runs: done, spokeWithCall: withCall, spokeAfterReceipt: again, saidItTwice: twice }))
if (twice > 0) process.exitCode = 1
