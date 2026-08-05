import type { Model, Context, StepOutput, ToolDecl, Message } from '../core/ports.ts'

/**
 * The provider driver: below the waist. OpenRouter is a provider, not the
 * model — the model is whatever the id names; this adapter plugs it into
 * the Model port by rendering the core's neutral step input into the
 * provider's wire format and parsing the response back — the chat
 * template's work, done at the API layer. Swap this class and the machine
 * runs on a different provider.
 */

type WirePart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }
  | { type: 'input_audio'; input_audio: { data: string; format: string } }

type WireMsg =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | WirePart[] }
  | { role: 'assistant'; content?: string | null; tool_calls?: WireCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

/**
 * A data block enters the wire as the modality itself when the core sent
 * bytes along — one switch to extend per modality. Without bytes (a text-only
 * model, an unsupported type, over budget) the text head speaks for it.
 */
const mediaMsg = (it: Message & { role: 'data' }): WireMsg => {
  if (it.bytes && it.media?.startsWith('image/'))
    return {
      role: 'user',
      content: [
        { type: 'text', text: it.text },
        { type: 'image_url', image_url: { url: `data:${it.media};base64,${it.bytes}` } },
      ],
    }
  if (it.bytes && it.media?.startsWith('audio/'))
    return {
      role: 'user',
      content: [
        { type: 'text', text: it.text },
        { type: 'input_audio', input_audio: { data: it.bytes, format: it.media.split('/')[1] ?? 'wav' } },
      ],
    }
  return { role: 'user', content: it.text }
}

type WireCall = { id: string; type: 'function'; function: { name: string; arguments: string } }

/**
 * The value of a tools cell, lifted into this wire's dialect. Schemas are
 * content the author wrote; this is where they meet a concrete wire — read
 * charitably, whichever prior was written: a bare string is a description;
 * a real JSON schema (under input_schema, parameters or params) rides as
 * written; a plain name → description map is lifted into one, optionality
 * a convention read from the text.
 */
const spec = (d: ToolDecl) => {
  const v = d.value
  let description = ''
  let parameters: Record<string, unknown> = { type: 'object', properties: {} }
  if (v != null && (typeof v !== 'object' || Array.isArray(v))) {
    description = String(v)
  } else if (v) {
    const o = v as Record<string, unknown>
    description = String(o.description ?? '')
    const raw = (o.input_schema ?? o.parameters ?? o.params) as Record<string, unknown> | undefined
    if (raw && typeof raw === 'object' && raw.properties && typeof raw.properties === 'object') {
      parameters = raw
    } else if (raw && typeof raw === 'object') {
      const entries = Object.entries(raw).map(([k, d]) => [k, String(d)] as const)
      parameters = {
        type: 'object',
        properties: Object.fromEntries(
          entries.map(([k, text]) => [k, { type: 'string', description: text }]),
        ),
        required: entries
          .filter(([, text]) => !text.trim().toLowerCase().startsWith('optional'))
          .map(([k]) => k),
      }
    }
  }
  return { type: 'function' as const, function: { name: d.name, description, parameters } }
}

/**
 * Parallel calls merge back in completion order, so the tape interleaves
 * freely — but providers demand call/result pairing: an assistant message's
 * tool_calls must be answered before the next assistant message. Group each
 * run of calls into one assistant message and answer it in call order.
 */
function messages(input: Context): WireMsg[] {
  const out: WireMsg[] = [{ role: 'system', content: input.system }]
  // Provider-minted ids repeat across turns (every fresh call list starts
  // at _0 again), so an id is not an identity — the tape's order is. A
  // result answers the earliest not-yet-answered call bearing its id:
  // pairing is positional, consumed as a queue, never a global id → result
  // map that would hand one late result to every same-id call in view.
  const answers = new Map<string, Array<Message & { role: 'result' }>>()
  for (const it of input.messages)
    if (it.role === 'result') {
      const q = answers.get(it.id) ?? []
      q.push(it)
      answers.set(it.id, q)
    }

  let batch: Array<Message & { role: 'call' }> = []
  const flush = () => {
    const answered = batch.filter((c) => answers.get(c.id)?.length)
    batch = []
    if (!answered.length) return
    out.push({
      role: 'assistant',
      tool_calls: answered.map((c) => ({
        id: c.id,
        type: 'function',
        function: { name: c.tool, arguments: c.args },
      })),
    })
    for (const c of answered) {
      out.push({ role: 'tool', tool_call_id: c.id, content: answers.get(c.id)!.shift()!.output })
    }
  }

  for (const it of input.messages) {
    if (it.role === 'call') {
      batch.push(it)
      continue
    }
    flush()
    if (it.role === 'user') out.push({ role: 'user', content: it.text })
    else if (it.role === 'assistant') out.push({ role: 'assistant', content: it.text })
    else if (it.role === 'data') out.push(mediaMsg(it))
    // results were consumed by flush(), keyed by id
  }
  flush()
  return out
}

const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions'

/**
 * Per-model wire tuning: every family carries its own sampling and
 * reasoning contract, and sending another family's knobs is how graves get
 * dug — a fixed-sampling model errors on temperature, a thinking model
 * starves without output headroom (reasoning and content share the budget,
 * and what gets truncated is the tool call), a mis-splitting one eats the
 * answer's first characters unless reasoning is kept off the wire. First
 * matching prefix wins; the resolved tuning IS the model's config, so the
 * core records the actual wire parameters as tape provenance.
 */
const TUNING: Array<
  [prefix: string, tuning: Record<string, unknown>, modalities: string[]]
> = [
  // kimi k3+: sampling fixed server-side (temperature 1.0, top_p 0.95 —
  // other values are errors); tool calls are emitted from inside the
  // reasoning stream — never exclude reasoning; needs headroom. Multimodal.
  ['moonshotai/kimi', { max_tokens: 32_000 }, ['image/']],
  // minimax: mis-splits the think/content boundary and eats the answer's
  // first characters unless reasoning is excluded from the response —
  // and even excluded, the boundary still occasionally eats a reply's
  // opening word (a greeting arrived as "! ..." on the mangled-completion
  // tape — absorbed, harmless); a thinking family — headroom, or the
  // truncation eats the tool call.
  ['minimax/', { temperature: 0.3, max_tokens: 16_000, reasoning: { exclude: true } }, []],
  // claude via openrouter: classic knobs; thinking stays provider-managed.
  ['anthropic/', { temperature: 0.3, max_tokens: 16_000 }, ['image/']],
  // gpt reasoning models ignore temperature; give agentic headroom.
  ['openai/gpt-5', { max_tokens: 16_000 }, ['image/']],
  ['google/gemini', { temperature: 0.3 }, ['image/', 'audio/']],
]

const DEFAULT_TUNING: [Record<string, unknown>, string[]] = [{ temperature: 0.3 }, []]

const modelFor = (id: string): [Record<string, unknown>, string[]] => {
  const hit = TUNING.find(([prefix]) => id.startsWith(prefix))
  return hit ? [hit[1], hit[2]] : DEFAULT_TUNING
}

/**
 * Family glitch signatures — the same genus of knowledge as TUNING: a
 * marker that CANNOT occur in honest text, because it is the family's own
 * native tool-call delimiter, leaking into content only when the
 * provider-side template parse breaks. Grown per family as tapes meet
 * them, like TUNING's rows.
 */
const GLITCH: Array<[prefix: string, marker: RegExp]> = [
  // minimax: its native delimiters leak around a broken tool-call parse
  // (the mangled-completion tape: a hallucinated widget schema ending in
  // "]<]minimax[>[</invoke>]<]minimax[>[</error>" landed as the final
  // reply, the turn ended on it, and the session died staring at it).
  ['minimax/', /\]<\]minimax\[>\[/],
]

/**
 * A completion the provider PROVABLY mangled is wire weather, never a
 * reply: landing it writes hallucinated garbage onto the eternal tape as
 * the line's own words and ends the turn as if it answered — a resample
 * heals a stochastic template break the way a retry heals a dropped
 * body. Two proofs, both structural: the finish reason claims a tool
 * call that never arrived (the provider's own confession — the call was
 * eaten), or a family's native tool markup stands in the content (the
 * marker no honest text contains). Returns the named cause, or
 * undefined for a sound completion.
 */
const mangled = (id: string, data: any): string | undefined => {
  const choice = data?.choices?.[0]
  const msg = choice?.message
  if (!msg) return undefined // the empty response has its own fault at the parse
  const finish = `${choice.finish_reason ?? ''}/${choice.native_finish_reason ?? ''}`
  if (/tool|function/.test(finish) && !msg.tool_calls?.length)
    return `finish reason "${finish}" claims a tool call, yet none arrived — the provider mangled the call`
  const g = GLITCH.find(([prefix]) => id.startsWith(prefix))
  if (g && typeof msg.content === 'string' && g[1].test(msg.content))
    return `the family's native tool markup (${g[1].source}) leaked into the text — a broken template parse`
  return undefined
}

export class OpenRouterProvider implements Model {
  /** The project baseline — debug here first; smarter models only after it holds. */
  readonly id = process.env.BERRY_MODEL ?? 'minimax/minimax-m3'
  readonly config = modelFor(this.id)[0]
  /** What the model natively sees beyond text — the core's sight budget keys on this. */
  readonly modalities = modelFor(this.id)[1]
  private readonly key = process.env.OPENROUTER_API_KEY

  async complete(input: Context, signal?: AbortSignal): Promise<StepOutput> {
    if (!this.key) throw new Error('OPENROUTER_API_KEY is not set')

    const body = JSON.stringify({
      model: this.id,
      messages: messages(input),
      ...(input.tools.length ? { tools: input.tools.map(spec) } : {}),
      ...this.config,
    })

    // The wire has weather: rate limits (429 — often delivered as a 200
    // with an error object inside), 5xx, and network drops are transient,
    // and a transient must not kill a turn. Bounded retries with backoff,
    // honoring Retry-After; a genuine refusal faults at once.
    let data: any
    for (let attempt = 1, wait = 1000; ; attempt++, wait *= 3) {
      let res: Response | undefined
      let failure: string | undefined
      try {
        res = await fetch(ENDPOINT, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.key}`,
            'Content-Type': 'application/json',
            'X-Title': 'berry',
          },
          body,
          signal,
        })
      } catch (e: any) {
        // A cancel is a verdict, not weather: never retried.
        if (signal?.aborted) throw e
        failure = `network: ${String(e?.message ?? e)}` // a drop is weather too
      }
      if (res) {
        if (res.ok) {
          // The body read is wire weather too: a 200 whose body the pipe
          // cut mid-stream dies in res.json() with "Unexpected end of
          // JSON input" — and unguarded, that escape killed a turn with
          // an unactionable trace (the fresh-boot tape, block 37). A
          // truncated body retries like any drop; only a cancel escapes.
          try {
            data = await res.json()
          } catch (e: any) {
            if (signal?.aborted) throw e
            data = undefined
            failure = `truncated body: ${String(e?.message ?? e)}`
          }
          if (data !== undefined) {
            const code = Number(data?.error?.code ?? 0)
            if (!data.error) {
              // A provably mangled completion retries like any drop — a
              // resample heals a stochastic template break; landing it
              // would write the breakage onto the eternal tape as words.
              const broken = mangled(this.id, data)
              if (!broken) break
              data = undefined
              failure = broken
            } else if (!(code === 408 || code === 429 || code >= 500)) {
              throw new Error(`${this.id}: ${JSON.stringify(data.error)}`)
            } else {
              failure = `${code} ${JSON.stringify(data.error).slice(0, 200)}`
            }
          }
        } else if (res.status === 408 || res.status === 429 || res.status >= 500) {
          failure = `${res.status} ${(await res.text().catch(() => '(unreadable body)')).slice(0, 200)}`
        } else {
          throw new Error(
            `${this.id}: ${res.status} ${await res.text().catch(() => '(unreadable body)')}`,
          )
        }
      }
      if (attempt >= 4) throw new Error(`${this.id}: still failing after ${attempt} tries — ${failure}`)
      if (signal?.aborted) throw new Error('cancelled during backoff')
      const after = Number(res?.headers.get('retry-after') ?? 0) * 1000
      await new Promise((r) => setTimeout(r, Math.min(Math.max(after, wait), 30_000)))
    }

    const choice = data.choices?.[0]
    const msg = choice?.message
    if (!msg) throw new Error(`${this.id}: empty response ${JSON.stringify(data).slice(0, 400)}`)
    // A turn truncated at the token limit before any tool call looks exactly
    // like laziness — the preamble made it out, the call did not. Name it.
    // The provider normalizes finish reasons and can normalize the evidence
    // away — the native reason is the model's own word; believe either.
    if (
      (choice.finish_reason === 'length' || choice.native_finish_reason === 'length') &&
      !msg.tool_calls?.length
    )
      throw new Error(
        `${this.id}: response truncated at the token limit before any tool call — raise max_tokens`,
      )

    return {
      text: msg.content ?? '',
      calls: ((msg.tool_calls ?? []) as WireCall[]).map((c) => ({
        id: c.id,
        tool: c.function.name,
        args: c.function.arguments || '{}',
      })),
    }
  }
}
