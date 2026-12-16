import {randomUUID} from 'node:crypto'
import {mkdir, readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {EvidenceReader, MissingEvidence, Redactor, writeJson} from './evidence.ts'
import type {EvaluationModel, Grade, Grader, CaseGrader} from './scenario.ts'
import {defaultAssessmentMs} from './scenario.ts'
import {directoryName} from '../utils/directory-name.ts'
import {modelPricing} from '../adapters/models/pricing.ts'
import {reportedTokens} from '../adapters/models/usage.ts'
import {evaluationCost, type ModelAllowance} from './model-allowance.ts'
import {LocalModels} from '../host/local-models.ts'
import {modelRequirement} from '../runtime/models/requirement.ts'
import {ModelAccessRequired} from '../host/models.ts'
import type {CredentialSource} from '../host/credential-access.ts'
import {caseRoutine, prepareReviewer, type CasePackage, type ReviewPlan} from './reviewer.ts'
import {runEvaluator} from './evaluator.ts'
import type {BindingDefinition} from '../runtime/linking/binding.ts'
import type {Value} from '../runtime/memory/value.ts'
import type {Outcome} from '../runtime/control/outcome.ts'

export type Assessment = Readonly<{
  id: string
  trialId: string
  sessionId: string
  evidence: string
  revision: string
  at: string
  status: Grade['status']
  charges: readonly (EvaluationModel & {role: 'scenario' | 'grader'; call: string; attempt: number; usd: string | null; inputTokens?: number; outputTokens?: number})[]
  grades: readonly (Grade & Readonly<{id: string; version: string; required: boolean; models?: readonly EvaluationModel[]}>)[]
}>

export async function evaluateCase(directory: string, graders: readonly (Grader | CaseGrader)[], revision: string, signal: AbortSignal,
  options: Readonly<{request?: {id: string; deadline: number}; allowance?: ModelAllowance; source?: CredentialSource; send?: typeof fetch; direct?: EvaluationModel; redactor?: Redactor; planned?: Readonly<Record<string, ReviewPlan>>
    case?: {bundle: CasePackage; parameters: Value; input: Value}
    exercise?: {program?: Awaited<ReturnType<typeof caseRoutine>>; resources?: readonly BindingDefinition[]; binding: BindingDefinition; input: Value; collect(outcome: Outcome): Promise<void>; assessmentTimeoutMs: number}
  }> = {}): Promise<Assessment> {
  const {redactor = new Redactor(), planned, exercise} = options
  const {id: trialId} = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'))
  if (typeof trialId !== 'string' || !trialId) throw new Error('Missing trial identity for assessment')
  let evidence = exercise ? undefined : await EvidenceReader.open(join(directory, 'evidence'))
  let gradingSignal = signal
  // Each grader reads the same immutable evidence independently. A slow audit
  // must not consume the shared deadline before other checks can report facts.
  const charges: Assessment['charges'][number][] = []
  const suppliers = new Map<string, LocalModels>(), linked = new Map<string, BindingDefinition>()
  function supply(reviewer: Awaited<ReturnType<typeof caseRoutine>>) {
    for (const binding of reviewer.composition.bindings) linked.set(binding.id, binding)
    for (const {kind, provider, model} of reviewer.selected) {
      let supplier = suppliers.get(provider)
      if (!supplier) {
        supplier = new LocalModels({provider}, undefined, undefined, options.source, {
          ...(options.send && {send: options.send}),
          funding: row => async (origin, maxOutputTokens) => {
            const reservation = await options.allowance?.funding(row)(origin, maxOutputTokens)
            if (reservation === null) return null
            const charge: Assessment['charges'][number] = {provider, model: String(row.id), role: evidence ? 'grader' : 'scenario',
              call: origin.id, attempt: origin.attempt, usd: null}
            charges.push(charge)
            return {async settle(usage, basis) {
              await reservation?.settle(usage, basis)
              charge.usd = evaluationCost(String(row.operation), modelPricing(row), usage, basis).usd
              const tokens = reportedTokens(usage)
              if (tokens?.input_tokens != null) charge.inputTokens = tokens.input_tokens
              if (tokens?.output_tokens != null) charge.outputTokens = tokens.output_tokens
            }, [Symbol.dispose]() {reservation?.[Symbol.dispose]()}}
          },
        })
        suppliers.set(provider, supplier)
      }
      supplier.select(modelRequirement(kind, {provider, model}))
    }
  }
  if (exercise?.program) {
    supply(exercise.program)
    for (const binding of exercise.resources ?? []) linked.set(binding.id, binding)
  }
  const grading: BindingDefinition[] = []
  for (const definition of graders) {
    const selection = planned?.['grade/' + definition.id]
    let selected: readonly EvaluationModel[] = [], preparation: unknown
    let imports: Record<string, string> = {}
    try {
      const reviewer = 'reads' in definition
        ? await caseRoutine(options.case!.bundle, definition.assess, directory, 'grade', signal, options.direct, selection)
        : await prepareReviewer(definition, directory, signal, selection && Object.values(selection.models), options.direct)
      selected = reviewer?.selected.map(({provider, model}) => ({provider, model})) ?? []
      if (planned && JSON.stringify(reviewer?.plan) !== JSON.stringify(selection))
        throw new Error('Reviewer routine or model selection differs from the evaluation plan.')
      if (reviewer) {
        supply(reviewer)
        imports = {...Object.fromEntries(reviewer.composition.entries), content_retain: 'content_retain'}
      }
    } catch (error) {preparation = error}
    grading.push({
      id: 'grade/' + definition.id, imports, body: {revision, grader: definition.id, version: definition.version},
      executor: {async execute(call) {
        const active = AbortSignal.any([call.signal, gradingSignal])
        let grade: Grade
        try {
          active.throwIfAborted()
          const observed = evidence
          if (!observed?.index.sealed) throw new MissingEvidence('The trial did not seal its evidence.')
          if (preparation) throw preparation
          if ('reads' in definition) {
            const records = await Promise.all(definition.reads.map(async name => [name, await observed.json(name)] as const))
            const result = await (await call.call(definition.assess, {evidence: Object.fromEntries(records), input: options.case!.input, parameters: options.case!.parameters} as Value)).wait()
            if (result.status !== 'completed') throw new Error('Grader ' + result.status + ': ' + JSON.stringify(result.value))
            grade = result.value as Grade
          } else grade = await definition.assess(observed, active, {call: call.call, content: call.content})
          if (!grade || !['pass', 'fail', 'inconclusive', 'error'].includes(grade.status) || typeof grade.explanation !== 'string' || !grade.explanation
            || !Array.isArray(grade.evidence) || !grade.evidence.length
            || grade.findings?.some(finding => !finding || typeof finding.summary !== 'string' || !finding.summary
              || !['runtime', 'adapter', 'composition', 'client', 'provider', 'evaluation', 'unknown'].includes(finding.layer)
              || !['observed', 'hypothesis'].includes(finding.confidence) || !Array.isArray(finding.evidence) || !finding.evidence.length)
            || [...grade.evidence, ...(grade.findings ?? []).flatMap(finding => finding.evidence)]
              .some(name => !observed.entry(name) || 'reads' in definition && !definition.reads.includes(name))
            || Object.values(grade.metrics ?? {}).some(value => typeof value !== 'number' || !Number.isFinite(value))) throw new Error('Grader returned an invalid result or evidence reference')
        } catch (error) { grade = {status: error instanceof MissingEvidence || error instanceof ModelAccessRequired ? 'inconclusive' : 'error', explanation: redactor.error(error), evidence: []} }
        const value = {...grade, id: definition.id, version: definition.version, required: definition.required, ...(selected.length && {models: selected})}
        return {status: 'completed', value: redactor.value(value) as Value}
      }},
    })
  }
  const {id, deadline} = options.request ?? {id: randomUUID(), deadline: Date.now() + defaultAssessmentMs}, assessments = join(directory, 'assessments')
  directoryName(id + '.sqlite')
  await mkdir(assessments, {recursive: true})
  const facilities = new Map<string, BindingDefinition>()
  if (exercise) facilities.set('evaluation.scenario', exercise.binding)
  facilities.set('evaluation.snapshot', {id: 'eval_snapshot', body: null, executor: {async execute(call) {
    if (exercise) {
      await exercise.collect(call.input as Outcome)
      gradingSignal = AbortSignal.any([signal, AbortSignal.timeout(exercise.assessmentTimeoutMs)])
    }
    evidence ??= await EvidenceReader.open(join(directory, 'evidence'))
    await evidence.verify(gradingSignal)
    return {status: 'completed', value: {hash: evidence.hash, complete: evidence.index.sealed && !evidence.index.gaps.length}}
  }}})
  facilities.set('evaluation.grade', {id: 'eval_grade', body: null, imports: Object.fromEntries(grading.map(g => [g.id, g.id])),
    executor: {async execute(call) {
      const result = await (await call.call(String(call.input), {trialId, evidence: evidence!.hash})).wait()
      return result
    }}})
  facilities.set('evaluation.charges', {id: 'eval_charges', body: null, executor: {async execute() {
    return {status: 'completed', value: charges}
  }}})
  const result = await runEvaluator(join(assessments, id + '.sqlite'), id, exercise ? 'evaluate' : 'review', facilities, [...grading, ...linked.values()], {
    id, trialId, revision, graders: grading.map(grader => grader.id),
    ...(exercise ? {scenario: exercise.input, timeout: exercise.assessmentTimeoutMs} : {evidence: evidence!.hash}),
  }, deadline, signal, [...suppliers.values()].flatMap(supplier => supplier.extensions)) as Assessment
  await writeJson(join(assessments, result.id + '.json'), result)
  return result
}
