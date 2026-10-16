import OpenAI from 'openai'
import {appendFile, mkdir, readFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {Comment, Dashboard, Trial} from './server.ts'

// A model finding may be a problem the review already decided: a task (a
// reviewer's comment or an accepted suggestion of another run, perhaps in work
// in another scenario's iteration), or a suggestion a reviewer rejected in any
// run. Triage matches such a finding to that decision: a duplicate stays with
// its task, so the reviewer does not take it up again and two sessions do not
// fix one problem; a repeated rejection is not proposed again. Whether two texts
// name one problem is a judgement, not text equality: other words, screens and
// journeys can show the same problem, so a model decides. The judge's
// assessment stays a judgement of its run alone; triage belongs to the review
// page, whose decisions change. A trial is triaged when its review completes
// and again when it is viewed after new decisions appeared; a match lasts while
// its decision stands, so an undone rejection lets its problem be proposed again.
// Triage is appended to `<root>/reviews/triage.jsonl`.

type Request = (body: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming, signal: AbortSignal) => Promise<OpenAI.Chat.Completions.ChatCompletion>
type Record = Readonly<{run: string; trial: string; assessment: string; decisions: readonly string[]; matches: readonly Readonly<{finding: string; decision: string}>[]}>

// A suggestion a reviewer rejected: in every run and scenario it is not proposed again until the rejection is undone.
export const rejectedSuggestion = (comment: Comment) => comment.status === 'rejected' && comment.origin === 'model' && comment.author === 'user'
// The review's decisions as a trial sees them: open reviewer comments and accepted suggestions of other runs, and every rejected suggestion.
export const decisions = (comments: readonly Comment[], trial: Pick<Trial, 'run' | 'id'>) => comments.filter(comment => !comment.duplicate
  && (rejectedSuggestion(comment) || comment.status === 'open' && (comment.origin !== 'model' || comment.author === 'user') && !(comment.run === trial.run && comment.trial === trial.id)))

const system = `You triage the problems a reviewer found on one journey through a consumer product against what its review already decided: open tasks, and suggestions a reviewer rejected. A finding matches a task when doing what the task asks would fix the finding; it matches a rejected suggestion when it reports the problem that suggestion reported. Either way it is the same element, part of a screen or behaviour, with the same problem, even in other words, on another screen of the product or in another journey. A different problem in the same area is no match. Match a finding to at most one decision, the closest; leave a finding unmatched when none covers it.`
const format: OpenAI.ResponseFormatJSONSchema = {type: 'json_schema', json_schema: {name: 'triage', strict: true,
  schema: {type: 'object', additionalProperties: false, required: ['matches'], properties: {matches: {type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['finding', 'decision'], properties: {finding: {type: 'integer'}, decision: {type: 'string'}}}}}},
}}

const key = (trial: Pick<Trial, 'run' | 'id'>) => `${trial.run}/${trial.id}`

export class Triage {
  readonly #dashboard: Dashboard
  readonly #request: Request | undefined
  readonly #model: string
  readonly #pending = new Map<string, Promise<void>>()
  // A failed triage is tried again after ten minutes.
  readonly #failed = new Map<string, number>()
  constructor(dashboard: Dashboard, options: Readonly<{request?: Request; model?: string}> = {}) {
    this.#dashboard = dashboard
    this.#model = options.model ?? process.env.BERRY_UX_MODEL ?? 'anthropic/claude-opus-5.5'
    const credential = process.env.OPENROUTER_API_KEY
    this.#request = options.request ?? (credential ? (body, signal) => new OpenAI({apiKey: credential, baseURL: 'https://openrouter.ai/api/v1',
      organization: null, project: null, timeout: 300000, logLevel: 'off'}).chat.completions.create(body, {signal}) : undefined)
  }
  get #file() {return join(this.#dashboard.root, 'reviews', 'triage.jsonl')}
  async #records(): Promise<Map<string, Record>> {
    const text = await readFile(this.#file, 'utf8').catch(error => {if (error.code === 'ENOENT') return ''; throw error})
    return new Map(text.split('\n').filter(Boolean).map(line => JSON.parse(line) as Record).map(record => [key({run: record.run, id: record.trial}), record]))
  }
  // The trial's latest review and the summaries of its findings.
  async #findings(trial: Trial) {
    const assessment = await this.#dashboard.assessment(trial)
    return {at: assessment?.at, findings: [...new Set((assessment?.grades ?? []).flatMap(grade => grade.findings ?? []).map(finding => finding.summary))]}
  }
  // The decision each finding of the trial matches, by the finding's summary, while that decision stands.
  async duplicates(trial: Trial): Promise<ReadonlyMap<string, string>> {
    const record = (await this.#records()).get(key(trial)), {at} = await this.#findings(trial)
    const standing = new Set(decisions(await this.#dashboard.comments(), trial).map(decision => decision.id))
    return new Map(record && record.assessment === at ? record.matches.filter(match => standing.has(match.decision)).map(match => [match.finding, match.decision]) : [])
  }
  // Triages the trial when its latest review has no triage or new decisions appeared since; resolves when done.
  async ensure(trial: Trial): Promise<void> {
    const pending = this.#pending.get(key(trial))
    if (pending) return pending
    if (Date.now() - (this.#failed.get(key(trial)) ?? 0) < 600000) return
    const {at, findings} = await this.#findings(trial)
    if (!at) return
    const decided = decisions(await this.#dashboard.comments(), trial), record = (await this.#records()).get(key(trial))
    if (record?.assessment === at && decided.every(decision => record.decisions?.includes(decision.id))) return
    const work = (async () => {
      const matches: {finding: string; decision: string}[] = []
      if (findings.length && decided.length) {
        if (!this.#request) throw new Error('Triage needs OPENROUTER_API_KEY')
        const completion = await this.#request({model: this.#model, max_tokens: 4000, response_format: format, messages: [{role: 'system', content: system},
          {role: 'user', content: JSON.stringify({findings: findings.map((summary, id) => ({id, summary})),
            decisions: decided.map(decision => ({id: decision.id, kind: rejectedSuggestion(decision) ? 'rejected' : 'task',
              journey: decision.scenario.split('/').pop()!.replace(/\.ts$/, ''), step: decision.step, text: decision.text.slice(0, 600)}))})}]},
        AbortSignal.timeout(300000))
        const answer = JSON.parse(completion.choices[0]?.message.content ?? '{}') as {matches?: {finding?: unknown; decision?: unknown}[]}
        for (const match of Array.isArray(answer.matches) ? answer.matches : []) {
          const finding = Number.isInteger(match.finding) ? findings[match.finding as number] : undefined
          if (finding && decided.some(decision => decision.id === match.decision) && !matches.some(item => item.finding === finding)) matches.push({finding, decision: match.decision as string})
        }
      }
      await mkdir(join(this.#dashboard.root, 'reviews'), {recursive: true})
      await appendFile(this.#file, JSON.stringify({run: trial.run, trial: trial.id, assessment: at, decisions: decided.map(decision => decision.id), matches}) + '\n', {mode: 0o600})
    })().catch(error => {
      this.#failed.set(key(trial), Date.now())
      console.log(JSON.stringify({triage: key(trial), error: error instanceof Error ? error.message : String(error)}))
    }).finally(() => this.#pending.delete(key(trial)))
    this.#pending.set(key(trial), work)
    return work
  }
  // Called periodically: triages one reviewed trial at a time that has no triage for its latest review yet.
  async tick(): Promise<void> {
    if (this.#pending.size) return
    const records = await this.#records()
    for (const run of await this.#dashboard.runs()) for (const trial of await this.#dashboard.trials(run)) {
      if (trial.status === 'running' || Date.now() - (this.#failed.get(key(trial)) ?? 0) < 600000) continue
      const {at, findings} = await this.#findings(trial)
      if (!at || !findings.length || records.get(key(trial))?.assessment === at) continue
      void this.ensure(trial)
      return
    }
  }
}
