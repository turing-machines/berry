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

type WireMsg =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content?: string | null; tool_calls?: WireCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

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
    // results were consumed by flush(), keyed by id
  }
  flush()
  return out
}

const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions'

export class OpenRouterProvider implements Model {
  readonly id = process.env.BERRY_MODEL ?? 'minimax/minimax-m3'
  readonly config = { temperature: 0.3 }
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

    const msg = data.choices?.[0]?.message
    if (!msg) throw new Error(`${this.id}: empty response ${JSON.stringify(data).slice(0, 400)}`)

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
