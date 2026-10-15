import OpenAI from 'openai'
import type {Grade, Grader} from '../scenario.ts'
import type {EvidenceReader} from '../evidence.ts'
import {readSections, readSteps, type RecordedSection, type RecordedStep} from '../steps.ts'
import {consumerAudience, designStandard} from '../audience.ts'

// A model reviews a recorded journey for the product's mainstream audience:
// each step's screen, then the whole flow. Its findings are hypotheses for a
// person to accept or reject; they never decide the trial. The prompts below,
// the model and the token use are retained with each assessment through this
// source. The review reaches the model through OpenRouter's OpenAI-compatible API.
export const uxVersion = '5'
type Request = (body: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming, signal: AbortSignal) => Promise<OpenAI.Chat.Completions.ChatCompletion>

const categories = {
  visual: 'Visual defect', complexity: 'Unnecessary complexity', technical: 'Technical detail shown', error: 'Error',
  friction: 'Friction', latency: 'Slow response', expectation: 'Unexpected result',
} as const

const kinds = `- visual: broken, clipped, overlapping, misaligned, inconsistent or unfinished-looking rendering
- complexity: controls, options, text or choices this audience does not need here; anything that could be removed, hidden or merged with the same result
- technical: developer words, identifiers, file names, paths, codes, protocol or internal terms the person can see
- error: an error the person meets, or a recorded platform error that affects them; error text that is not plain language
- friction: an extra, confusing or avoidable action; a decision or confirmation the product could take care of itself
- latency: noticeably slow for what it does (about 1 s keeps the flow; 10 s loses attention)
- expectation: the result is not what this audience would expect, or they cannot tell what happened or what to do next`

const sample = 'The journey uses controlled sample content: placeholder messages, sample files and fixed answers. Do not report that content itself. In two or three sentences, name the visible element, the concrete problem, and what the designers would remove or how they would redo it. Report each problem once. Do not guess about anything the evidence does not show.'

const system = `You review one step of a journey through Berry, a consumer product, as the world's best Apple designers review a release candidate.

${designStandard}

${consumerAudience}

A person performed the step through the real interface; you see the screen before and after it. Judge only this step: what its screens show and how long this step itself took. A separate review of the whole flow judges what spans several steps, such as a long overall wait; do not report it here. Report every problem this audience would meet on this screen:
${kinds}

${sample} Return an empty list when the step would satisfy this audience.`

const flowSystem = `You review a whole journey through Berry, a consumer product, as the world's best Apple designers review a release candidate.

${designStandard}

${consumerAudience}

You see every step of one journey in order, with the screen after it. Judge the flow as a whole for this audience: how many steps, screens and decisions it takes compared with the best consumer apps for the same goal; steps that could disappear or happen automatically; confirmations and choices the product could make itself; dead ends, unclear transitions, and terms or layouts that change between screens; moments where the person cannot tell what happened or what to do next. Report problems of the flow; leave problems that sit within one screen to the per-step review. Kinds:
${kinds}

${sample} List the numbers of the steps each problem involves. Return an empty list when the flow would satisfy this audience.`

// Structured output: current Claude models refuse a forced tool choice.
const format: OpenAI.ResponseFormatJSONSchema = {type: 'json_schema', json_schema: {name: 'findings', strict: true,
  schema: {type: 'object', additionalProperties: false, required: ['findings'], properties: {findings: {type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['category', 'summary'],
    properties: {category: {type: 'string', enum: Object.keys(categories)}, summary: {type: 'string'}}}}}},
}}

const flowFormat: OpenAI.ResponseFormatJSONSchema = {type: 'json_schema', json_schema: {name: 'flow', strict: true,
  schema: {type: 'object', additionalProperties: false, required: ['findings'], properties: {findings: {type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['category', 'summary', 'steps'],
    properties: {category: {type: 'string', enum: Object.keys(categories)}, summary: {type: 'string'}, steps: {type: 'array', items: {type: 'integer'}}}}}}},
}}

const merge = `You receive problems reviewers reported on one user journey: some about one step's screen, some about the flow across several steps. The same problem is often reported again on later steps while the same screen or element stays visible, or by both reviews. Group the reports that describe the same underlying problem and write one concise summary per group, one or two sentences naming the element. Never merge different problems. Every report id belongs to exactly one group.`

const groupFormat: OpenAI.ResponseFormatJSONSchema = {type: 'json_schema', json_schema: {name: 'groups', strict: true,
  schema: {type: 'object', additionalProperties: false, required: ['groups'], properties: {groups: {type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['ids', 'summary'],
    properties: {ids: {type: 'array', items: {type: 'integer'}}, summary: {type: 'string'}}}}}},
}}

// Steps in order under their journey sections. Between sections the evaluation
// returns the application to its starting screen; a reviewer must not take that
// for a user action.
const sectioned = 'The journey has independent sections. Before each section but the first, the evaluation returns the application to its starting screen; that change is not a user action, so do not report it. A failed step ends only its own section.'
const outline = (steps: readonly RecordedStep[], sections: readonly RecordedSection[], line: (step: RecordedStep) => string) => {
  const lines: string[] = []
  let current: string | undefined
  for (const step of steps) {
    if (step.section !== undefined && step.section !== current) {
      const section = sections.find(item => item.name === step.section)
      lines.push(`Section ${section?.index ?? '?'}. ${step.section}${section ? ` (${section.status})` : ''}:`)
    }
    current = step.section
    lines.push((current !== undefined ? '  ' : '') + line(step))
  }
  return lines.join('\n')
}

const clip = (text: string, limit: number) => text.length > limit ? text.slice(0, limit) + '\n[truncated]' : text
const image = async (evidence: EvidenceReader, name: string): Promise<OpenAI.Chat.Completions.ChatCompletionContentPartImage> =>
  ({type: 'image_url', image_url: {url: 'data:image/png;base64,' + Buffer.from(await evidence.bytes(name)).toString('base64')}})

export function uxGrader(options: Readonly<{model?: string; request?: Request}> = {}): Grader {
  const model = options.model ?? process.env.BERRY_UX_MODEL ?? 'anthropic/claude-opus-5.5'
  return {
    id: 'ux', version: uxVersion, required: false,
    async assess(evidence, signal): Promise<Grade> {
      const steps = await readSteps(evidence)
      if (!steps.length) return {status: 'inconclusive', explanation: 'The journey recorded no steps.', evidence: ['scenario']}
      const records = steps.map(step => step.record)
      const key = process.env.OPENROUTER_API_KEY
      const request = options.request ?? (key ? (body, signal) => new OpenAI({apiKey: key, baseURL: 'https://openrouter.ai/api/v1',
        organization: null, project: null, timeout: 300000, logLevel: 'off'}).chat.completions.create(body, {signal}) : undefined)
      if (!request) return {status: 'inconclusive', explanation: 'The model judge needs OPENROUTER_API_KEY. Regrade this trial with `npm run eval -- assess <trial-directory>`.', evidence: records}
      const {description} = await evidence.json<{description: string}>('scenario'), sections = await readSections(evidence)
      const journey = [`Scenario: ${description}`, ...(sections.length ? [sectioned] : [])].join('\n\n')
      // The steps around this one name its place in the journey; their durations belong to the flow review.
      const overview = outline(steps, sections, step => `${step.index}. ${step.name}`)
      const usage = {input: 0, output: 0}
      const ask = async (messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[], format: OpenAI.ResponseFormatJSONSchema, limit: number, signal: AbortSignal) => {
        const completion = await request({model, max_tokens: limit, response_format: format, messages}, signal)
        usage.input += completion.usage?.prompt_tokens ?? 0; usage.output += completion.usage?.completion_tokens ?? 0
        const answer = completion.choices[0]?.message.content
        return answer ? JSON.parse(answer) as Record<string, unknown> : undefined
      }
      // A report involves one step, or several in order when it is about the flow.
      type Report = {category: keyof typeof categories; summary: string; steps: readonly RecordedStep[]}
      const review = async (step: RecordedStep, previous: RecordedStep | undefined, signal: AbortSignal): Promise<Report[]> => {
        const content: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [{type: 'text', text: [
          journey, `Journey steps:\n${overview}`, `This step: ${step.index}. ${step.name}${step.section !== undefined ? ` (section ${step.section})` : ''}`,
          `Status: ${step.status}${step.error ? ` (${clip(step.error, 1000)})` : ''}`,
          `Duration until the expected result: ${step.durationMs} ms`,
          `Platform errors during the step: ${clip(JSON.stringify(step.errors), 4000)}`,
          `Accessibility tree of the screen:\n${step.aria ? clip(Buffer.from(await evidence.bytes(step.aria)).toString(), 15000) : step.capture ?? 'unavailable'}`,
        ].join('\n\n')}]
        if (previous?.screenshot && previous.section === step.section) content.push({type: 'text', text: 'Screen before this step:'}, await image(evidence, previous.screenshot))
        if (step.screenshot) content.push({type: 'text', text: 'Screen after this step:'}, await image(evidence, step.screenshot))
        const reported = (await ask([{role: 'system', content: system}, {role: 'user', content}], format, 2048, signal))?.findings
        if (!Array.isArray(reported)) throw new Error(`The model returned no findings for step ${step.index}`)
        return reported.flatMap(item => {
          const {category, summary} = item as {category?: string; summary?: unknown}
          return category && category in categories && typeof summary === 'string' && summary.trim()
            ? [{category: category as keyof typeof categories, summary: summary.trim(), steps: [step]}] : []
        })
      }
      // Four concurrent reviews; each step stays a separate bounded request.
      // The first failure cancels the remaining requests.
      const results: Report[][] = new Array(steps.length), failed = new AbortController()
      const bounded = AbortSignal.any([signal, failed.signal])
      let next = 0
      await Promise.all(Array.from({length: Math.min(4, steps.length)}, async () => {
        try {
          while (next < steps.length) {bounded.throwIfAborted(); const index = next++; results[index] = await review(steps[index]!, steps[index - 1], bounded)}
        } catch (error) {failed.abort(error); throw error}
      }))
      // The flow review sees every screen in order; a request takes at most 90 images.
      const shown = steps.filter(step => step.screenshot), every = Math.ceil(shown.length / 90)
      const flow: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [{type: 'text', text: [journey,
        `Journey steps:\n${outline(steps, sections, step => `${step.index}. ${step.name} (${(step.durationMs / 1000).toFixed(1)} s, ${step.status}${step.errors.length ? `, ${step.errors.length} platform errors` : ''})`)}`].join('\n\n')}]
      for (const step of shown.filter((_, index) => index % every === 0)) flow.push({type: 'text', text: `Screen after step ${step.index}. ${step.name}:`}, await image(evidence, step.screenshot!))
      const flowed = (await ask([{role: 'system', content: flowSystem}, {role: 'user', content: flow}], flowFormat, 8000, signal))?.findings
      if (!Array.isArray(flowed)) throw new Error('The model returned no findings for the flow')
      const reports = [...results.flat(), ...flowed.flatMap(item => {
        const {category, summary, steps: numbers} = item as {category?: string; summary?: unknown; steps?: unknown}
        const involved = steps.filter(step => Array.isArray(numbers) && numbers.includes(step.index))
        return category && category in categories && typeof summary === 'string' && summary.trim() && involved.length
          ? [{category: category as keyof typeof categories, summary: summary.trim(), steps: involved}] : []
      })]
      // A problem stays visible across several steps and is reported on each.
      // One text-only pass groups those reports; every report keeps a group.
      const groups: {ids: number[]; summary: string}[] = [], grouped = new Set<number>()
      if (reports.length > 1) {
        const answer = await ask([{role: 'system', content: merge}, {role: 'user', content: JSON.stringify(reports.map((report, id) =>
          ({id, steps: report.steps.map(step => step.index), category: report.category, summary: report.summary})))}], groupFormat, 16000, signal)
        for (const group of Array.isArray(answer?.groups) ? answer.groups as {ids?: unknown; summary?: unknown}[] : []) {
          const ids = (Array.isArray(group.ids) ? group.ids : []).filter((id): id is number => Number.isInteger(id) && id >= 0 && id < reports.length && !grouped.has(id))
          if (!ids.length || typeof group.summary !== 'string' || !group.summary.trim()) continue
          for (const id of ids) grouped.add(id)
          groups.push({ids: ids.sort((a, b) => a - b), summary: group.summary.trim()})
        }
      }
      for (const [id, report] of reports.entries()) if (!grouped.has(id)) groups.push({ids: [id], summary: report.summary})
      const first = (group: {ids: number[]}) => Math.min(...group.ids.map(id => reports[id]!.steps[0]!.index))
      const findings = groups.sort((a, b) => first(a) - first(b)).map(group => {
        const members = group.ids.map(id => reports[id]!), {category} = members[0]!
        const involved = members.flatMap(member => member.steps).sort((a, b) => a.index - b.index)
        return {summary: `${categories[category]}: ${group.summary}`, layer: category === 'error' || category === 'latency' ? 'unknown' as const : 'client' as const,
          confidence: 'hypothesis' as const, evidence: [...new Set(involved.flatMap(step => [step.record, ...(step.screenshot ? [step.screenshot] : [])]))]}
      })
      return {status: findings.length ? 'inconclusive' : 'pass',
        explanation: `${model} reviewed ${steps.length} steps and the whole flow for mainstream consumers; ${reports.length} reports describe ${findings.length} distinct problems. They are hypotheses for a person to accept or reject.`,
        evidence: records, findings, metrics: {steps: steps.length, reports: reports.length, findings: findings.length, inputTokens: usage.input, outputTokens: usage.output}}
    },
  }
}
