/** Whether the live voice keeps the conversation's language when a short sound is misheard as another: the asks are
 * spoken as sound in one session, in order, and each reply's script is counted. A reply in another language after a
 * fragment is this probe's failure. Needs GEMINI_API_KEY.
 *   ASKS="a whole sentence|a fragment" EXPECT=cyrillic LANGUAGES=ru-RU,en-US node scripts/live-language-probe.ts [runs]
 * LANGUAGES is the hint a client's languages give; without it the provider detects by itself. */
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
const asks = (process.env.ASKS ?? "Tell me in two sentences how a bicycle gearbox works.|What?").split("|").map(ask => ask.trim()).filter(Boolean)
const expected = process.env.EXPECT === "cyrillic" ? /[\u0400-\u04FF]/ : /[A-Za-z]/
const other = process.env.EXPECT === "cyrillic" ? /[A-Za-z]/g : /[\u0400-\u04FF]/g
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
const runs = Number(process.argv[2] ?? 3)
let replies = 0, drifted = 0
for (let n = 0; n < runs; n++) {
  let session: LiveSession | undefined
  try {
    const heard: string[] = []
    let context: Context = { request: `language-${n}`, system: seed, messages: [], tools: [], addresses: [] }
    session = await factory.openLive("gemini-live", { context, maxDurationMs: 120_000, ...(process.env.LANGUAGES ? { languages: process.env.LANGUAGES.split(",") } : {}), onInput: text => { heard.push(text); return `heard-${n}-${heard.length}` }, onEvent: () => {} })
    for (const [at, ask] of asks.entries()) {
      const pcm = await speech(ask), before = heard.length
      for (let k = 0; k < pcm.length; k += 3200) { session.input(pcm.subarray(k, Math.min(pcm.length, k + 3200))); await sleep(100) }
      const silence = new Uint8Array(3200)
      for (let k = 0; k < 80 && heard.length === before; k++) { session.input(silence); await sleep(100) }
      if (heard.length === before) { console.log(n, at, "nothing heard"); break }
      context = { ...context, messages: [...context.messages, { role: "user", address: `heard-${n}-${heard.length}`, event: `heard-${n}-${heard.length}`, content: [{ kind: "text", text: heard.at(-1)! }] }] as never }
      const reply = await session.generate(context)
      const said = reply.items.filter(item => item.kind === "text").map(item => item.kind === "text" ? item.text : "").join("")
      context = { ...context, messages: [...context.messages, { role: "assistant", address: `said-${n}-${at}`, content: [{ kind: "text", text: said }], ...(reply.continuation === undefined ? {} : { continuation: { ...reply.continuation, address: `cont-${n}-${at}` } }) }] as never }
      const foreign = (said.match(other) ?? []).length, own = expected.test(said)
      const drift = said.trim() !== "" && (!own || foreign > said.length / 3)
      replies += said.trim() === "" ? 0 : 1
      drifted += drift ? 1 : 0
      console.log(n, at, "| heard:", JSON.stringify(heard.at(-1)!.slice(0, 50)), "| said:", JSON.stringify(said.slice(0, 90)), drift ? "  <-- ANOTHER LANGUAGE" : "")
    }
  } catch (error) { console.log(n, "error", String(error instanceof Error ? error.message : error).slice(0, 160)) } finally { session?.close() }
}
console.log(JSON.stringify({ replies, inAnotherLanguage: drifted }))
if (drifted > 0) process.exitCode = 1
