import type {
  ParamDecl,
  Model,
  StepInput,
  StepOutput,
  ToolDecl,
  TranscriptItem,
} from '../core/ports.ts'

/**
 * The provider driver: below the waist. OpenRouter is a provider, not the
 * model — the model is whatever the id names; this adapter plugs it into
 * the Model port by rendering the kernel's neutral step input into the
 * provider's wire format — "the tools array of an LLM API call is a
 * rendered descriptor table" — and parsing the response back. Swap this
 * class and the machine runs on a different provider.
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
 * A data block enters the wire as the modality itself when the kernel sent
 * bytes along — one switch to extend per modality. Without bytes (a text-only
 * model, an unsupported type, over budget) the text head speaks for it.
 */
const mediaMsg = (it: TranscriptItem & { kind: 'data' }): WireMsg => {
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

const param = (p: ParamDecl) => ({
  type: p.kind ?? 'string',
  description: p.description,
  ...(p.enum ? { enum: p.enum } : {}),
})

const spec = (d: ToolDecl) => ({
  type: 'function' as const,
  function: {
    name: d.name,
    description: d.description,
    parameters: {
      type: 'object' as const,
      properties: Object.fromEntries(Object.entries(d.params).map(([k, p]) => [k, param(p)])),
      required: Object.entries(d.params)
        .filter(([, p]) => !p.optional)
        .map(([k]) => k),
    },
  },
})

/**
 * Parallel calls merge back in completion order, so the tape interleaves
 * freely — but providers demand call/result pairing: an assistant message's
 * tool_calls must be answered before the next assistant message. Group each
 * run of calls into one assistant message and answer it in call order.
 */
function messages(input: StepInput): WireMsg[] {
  const out: WireMsg[] = [{ role: 'system', content: input.system }]
  const results = new Map<string, TranscriptItem & { kind: 'result' }>()
  for (const it of input.transcript) if (it.kind === 'result') results.set(it.id, it)

  let batch: Array<TranscriptItem & { kind: 'call' }> = []
  const flush = () => {
    const answered = batch.filter((c) => results.has(c.id))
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
      out.push({ role: 'tool', tool_call_id: c.id, content: results.get(c.id)!.output })
    }
  }

  for (const it of input.transcript) {
    if (it.kind === 'call') {
      batch.push(it)
      continue
    }
    flush()
    if (it.kind === 'user') out.push({ role: 'user', content: it.text })
    else if (it.kind === 'agent') out.push({ role: 'assistant', content: it.text })
    else if (it.kind === 'data') out.push(mediaMsg(it))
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
 * kernel records the actual wire parameters as tape provenance.
 */
const TUNING: Array<
  [prefix: string, tuning: Record<string, unknown>, modalities: string[]]
> = [
  // kimi k3+: sampling fixed server-side (temperature 1.0, top_p 0.95 —
  // other values are errors); tool calls are emitted from inside the
  // reasoning stream — never exclude reasoning; needs headroom. Multimodal.
  ['moonshotai/kimi', { max_tokens: 32_000 }, ['image/']],
  // minimax: mis-splits the think/content boundary and eats the answer's
  // first characters unless reasoning is excluded from the response.
  ['minimax/', { temperature: 0.3, reasoning: { exclude: true } }, []],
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

export class OpenRouterProvider implements Model {
  readonly id = process.env.BERRY_MODEL ?? 'moonshotai/kimi-k3'
  readonly config = modelFor(this.id)[0]
  /** What the model natively sees beyond text — the kernel's sight budget keys on this. */
  readonly modalities = modelFor(this.id)[1]
  private readonly key = process.env.OPENROUTER_API_KEY

  async complete(input: StepInput): Promise<StepOutput> {
    if (!this.key) throw new Error('OPENROUTER_API_KEY is not set')

    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.key}`,
        'Content-Type': 'application/json',
        'X-Title': 'berry',
      },
      body: JSON.stringify({
        model: this.id,
        messages: messages(input),
        ...(input.tools.length ? { tools: input.tools.map(spec) } : {}),
        ...this.config,
      }),
    })

    if (!res.ok) throw new Error(`${this.id}: ${res.status} ${await res.text()}`)

    const data = (await res.json()) as any
    if (data.error) throw new Error(`${this.id}: ${JSON.stringify(data.error)}`)

    const choice = data.choices?.[0]
    const msg = choice?.message
    if (!msg) throw new Error(`${this.id}: empty response ${JSON.stringify(data).slice(0, 400)}`)
    // A turn truncated at the token limit before any tool call looks exactly
    // like laziness — the preamble made it out, the call did not. Name it.
    if (choice.finish_reason === 'length' && !msg.tool_calls?.length)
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
