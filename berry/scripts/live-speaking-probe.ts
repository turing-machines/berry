/** A probe of Gemini Live's roads to a listener that speaks only when told: manual activity (the model waits for
 * activityEnd), input transcription under it, and proactive audio (the model itself declines to answer). Speech is
 * synthesized by Gemini's TTS row, so the probe needs only GEMINI_API_KEY. Run: node scripts/live-speaking-probe.ts */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { GoogleGenAI, Modality, type LiveServerMessage } from "@google/genai"

const env = Object.fromEntries(readFileSync(new URL("../../.env", import.meta.url), "utf8").split("\n").flatMap(line => { const m = /^([A-Z_]+)=(.*)$/.exec(line.trim()); return m ? [[m[1]!, m[2]!.replace(/^"|"$/g, "")]] : [] }))
const key = process.env.GEMINI_API_KEY ?? env.GEMINI_API_KEY
if (!key) throw new Error("GEMINI_API_KEY")
const ai = new GoogleGenAI({ apiKey: key, ...(process.env.API_VERSION ? { httpOptions: { apiVersion: process.env.API_VERSION } } : {}) })
const LIVE = process.env.LIVE_MODEL ?? "gemini-3.1-flash-live-preview"
const TTS = process.env.TTS_MODEL ?? "gemini-2.5-flash-preview-tts"
const t0 = performance.now(); const at = () => Math.round(performance.now() - t0)
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

async function speech(text: string): Promise<Uint8Array> {
  const cache = `${process.env.SPEECH_CACHE ?? "/tmp"}/floor-${Buffer.from(text).toString("hex").slice(0, 24)}.pcm`
  if (existsSync(cache)) { console.log(JSON.stringify({ tts: text.slice(0, 40), cached: true })); return new Uint8Array(readFileSync(cache)) }
  console.log(JSON.stringify({ tts: text.slice(0, 40), synthesizing: true }))
  const response = await ai.models.generateContent({ model: TTS, contents: [{ role: "user", parts: [{ text }] }],
    config: { responseModalities: [Modality.AUDIO], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } } } } })
  const part = response.candidates?.[0]?.content?.parts?.find(p => p.inlineData?.data)
  if (!part?.inlineData?.data) throw new Error("no audio from TTS: " + JSON.stringify(response).slice(0, 300))
  const pcm24 = new Int16Array(Buffer.from(part.inlineData.data, "base64").buffer.slice(0))
  // 24 kHz to 16 kHz by linear interpolation: a probe's ear, not a product's.
  const out = new Int16Array(Math.floor(pcm24.length * 2 / 3))
  for (let i = 0; i < out.length; i++) { const x = i * 1.5, j = Math.floor(x), f = x - j; out[i] = Math.round((pcm24[j] ?? 0) * (1 - f) + (pcm24[j + 1] ?? pcm24[j] ?? 0) * f) }
  console.log(JSON.stringify({ tts: text.slice(0, 40), mime: part.inlineData.mimeType, seconds: +(out.length / 16000).toFixed(1) }))
  writeFileSync(cache, new Uint8Array(out.buffer))
  return new Uint8Array(out.buffer)
}

type Log = { t: number; kind: string; text?: string }
async function session(name: string, config: Record<string, unknown>, run: (send: (v: Record<string, unknown>) => void, log: Log[]) => Promise<void>) {
  const log: Log[] = []
  let closed = false
  console.log(`${at()}ms connecting: ${name}`)
  const wire = await Promise.race([ai.live.connect({ model: LIVE, config: { responseModalities: [Modality.AUDIO], inputAudioTranscription: {}, outputAudioTranscription: {},
    systemInstruction: process.env.INSTRUCTION ?? "You are Berry, a voice assistant in a room with people. Answer briefly, in English.", ...config } as never,
    callbacks: { onopen: () => log.push({ t: at(), kind: "open" }), onmessage: (m: LiveServerMessage) => {
      const c = m.serverContent
      if (c?.inputTranscription?.text) log.push({ t: at(), kind: "in", text: c.inputTranscription.text })
      if (c?.outputTranscription?.text) log.push({ t: at(), kind: "out", text: c.outputTranscription.text })
      if (c?.modelTurn?.parts?.some(p => p.inlineData)) log.push({ t: at(), kind: "audio" })
      if (c?.interrupted) log.push({ t: at(), kind: "interrupted" })
      if (c?.generationComplete) log.push({ t: at(), kind: "generationComplete" })
      if (c?.turnComplete) log.push({ t: at(), kind: "turnComplete" })
      if (m.usageMetadata) log.push({ t: at(), kind: "usage", text: JSON.stringify({ in: m.usageMetadata.promptTokenCount, out: m.usageMetadata.responseTokenCount }) })
      if (m.goAway) log.push({ t: at(), kind: "goAway" })
    }, onerror: (e: unknown) => log.push({ t: at(), kind: "error", text: String((e as Error)?.message ?? e) }), onclose: (e: unknown) => { closed = true; log.push({ t: at(), kind: "close", text: String((e as { reason?: string })?.reason ?? "") }) } } }), sleep(30000).then(() => { throw new Error("connect timed out: " + JSON.stringify(log)) })])
  try { await run(v => { if (!closed) { if ("turns" in v) wire.sendClientContent(v as never); else wire.sendRealtimeInput(v as never) } }, log) } catch (error) { log.push({ t: at(), kind: "fault", text: (error as Error).message }) }
  wire.close()
  const folded: string[] = []; let inText = "", outText = ""
  for (const e of log) { if (e.kind === "in") inText += e.text; else if (e.kind === "out") outText += e.text; else { if (inText) { folded.push(`in:"${inText}"`); inText = "" } if (outText) { folded.push(`out:"${outText}"`); outText = "" } folded.push(`${e.t}ms ${e.kind}${e.text ? " " + e.text : ""}`) } }
  if (inText) folded.push(`in:"${inText}"`); if (outText) folded.push(`out:"${outText}"`)
  console.log(`\n=== ${name}\n` + folded.join("\n"))
}

const stream = async (send: (v: Record<string, unknown>) => void, pcm: Uint8Array) => {
  const chunk = 3200 // 100 ms of 16 kHz PCM16
  for (let o = 0; o < pcm.length; o += chunk) { send({ audio: { mimeType: "audio/pcm;rate=16000", data: Buffer.from(pcm.subarray(o, o + chunk)).toString("base64") } }); await sleep(100) }
}
const silence = async (send: (v: Record<string, unknown>) => void, ms: number) => {
  const chunk = Buffer.alloc(3200).toString("base64")
  for (let i = 0; i < ms / 100; i++) { send({ audio: { mimeType: "audio/pcm;rate=16000", data: chunk } }); await sleep(100) }
}

const aside = await speech("So I told him the meeting moved to Thursday, and he said that was fine with him.")
const ask = await speech("Hey Berry, what is the weather like in Lisbon today?")
// Gemini 3.8 Live has proactive audio permanently on and refuses the field; older rows take it explicitly.
const PRO = process.env.NO_PROACTIVITY ? {} : { proactivity: { proactiveAudio: true } }
const which = new Set((process.env.TESTS ?? "manual,proactive,baseline,elicit").split(","))
// The SDK's socket alone does not hold the loop between sessions.
const keep = setInterval(() => undefined, 1000)

if (which.has("manual")) await session("manual activity: VAD off, activityEnd is ours", { realtimeInputConfig: { automaticActivityDetection: { disabled: true } } }, async (send, log) => {
  send({ activityStart: {} }); log.push({ t: at(), kind: "activityStart" })
  await stream(send, aside); await silence(send, 4000)
  await stream(send, ask); await silence(send, 4000)
  log.push({ t: at(), kind: "note", text: `before activityEnd: ${log.filter(e => e.kind === "in").length} input transcription chunks, ${log.filter(e => e.kind === "audio").length} audio chunks from the model` })
  send({ activityEnd: {} }); log.push({ t: at(), kind: "activityEnd" })
  const began = performance.now(); while (!log.some(e => e.kind === "turnComplete" && e.t > log.find(x => x.kind === "activityEnd")!.t) && performance.now() - began < 20000) await sleep(200)
})

if (which.has("proactive")) await session("proactive audio: VAD on, the model may decline", PRO, async (send, log) => {
  await stream(send, aside); await silence(send, 8000)
  log.push({ t: at(), kind: "note", text: `after the aside: ${log.filter(e => e.kind === "audio").length} audio chunks from the model` })
  await stream(send, ask); await silence(send, 10000)
})

if (which.has("baseline")) await session("baseline: VAD on, no proactivity", {}, async (send, log) => {
  await stream(send, aside); await silence(send, 8000)
  log.push({ t: at(), kind: "note", text: `after the aside: ${log.filter(e => e.kind === "audio").length} audio chunks from the model` })
})

if (which.has("elicit")) await session("elicit: VAD on, proactive, then a client turn asks for words", PRO, async (send, log) => {
  await stream(send, aside); await silence(send, 6000)
  log.push({ t: at(), kind: "note", text: `after the aside: ${log.filter(e => e.kind === "audio").length} audio chunks from the model` })
  send({ turns: [{ role: "user", parts: [{ text: "Say in one sentence what you heard the people say." }] }], turnComplete: true }); log.push({ t: at(), kind: "clientContent" })
  await silence(send, 10000)
})

const STRICT = "You are Berry, a voice assistant in a room where people talk among themselves. Stay completely silent unless someone addresses you by name, Berry. Never comment on, summarize or acknowledge conversations that are not addressed to you. When addressed, answer briefly in English."
if (which.has("proactive-strict")) { process.env.INSTRUCTION = STRICT; await session("proactive + strict instruction", PRO, async (send, log) => {
  await stream(send, aside); await silence(send, 8000)
  log.push({ t: at(), kind: "note", text: `after the aside: ${log.filter(e => e.kind === "audio").length} audio chunks from the model` })
  await stream(send, ask); await silence(send, 10000)
  log.push({ t: at(), kind: "note", text: `after the ask: ${log.filter(e => e.kind === "audio").length} audio chunks from the model` })
  send({ turns: [{ role: "user", parts: [{ text: "Berry, say in one sentence what the people said before they asked you." }] }], turnComplete: true }); log.push({ t: at(), kind: "clientContent" })
  await silence(send, 10000)
}) }
if (which.has("strict")) { process.env.INSTRUCTION = STRICT; await session("strict instruction only, no proactivity", {}, async (send, log) => {
  await stream(send, aside); await silence(send, 8000)
  log.push({ t: at(), kind: "note", text: `after the aside: ${log.filter(e => e.kind === "audio").length} audio chunks from the model` })
  await stream(send, ask); await silence(send, 10000)
}) }

if (which.has("dialogue")) { process.env.INSTRUCTION = STRICT; const lines = [
  await speech("Did you see the numbers from the Berlin office this morning?"),
  await speech("Yes, they came in about ten percent under what we planned."),
  await speech("We should ask Berry to pull the last three months for comparison."),
  await speech("Berry, can you pull the Berlin revenue for the last three months?")]
  await session("dialogue: two people talk, Berry is mentioned, then addressed", {}, async (send, log) => {
    for (const [i, line] of lines.entries()) { await stream(send, line); await silence(send, 6000); log.push({ t: at(), kind: "note", text: `after line ${i + 1}: ${log.filter(e => e.kind === "audio").length} audio chunks so far` }) }
    await silence(send, 6000)
  }) }
clearInterval(keep)
