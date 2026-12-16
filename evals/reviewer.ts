import {mkdir, mkdtemp, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {LocalModels} from '../host/local-models.ts'
import {preparePackageBindings} from '../host/package-linker.ts'
import {evaluationDirectory, normalizeRelativePath, readPackageManifest, splitTarget, type PackageManifest} from '../host/package-manifest.ts'
import {PackageStore} from '../host/package-store.ts'
import {RunnerRegistry} from '../host/runners.ts'
import type {BindingDefinition} from '../runtime/linking/binding.ts'
import type {ModelKind} from '../runtime/models/kind.ts'
import {modelRequirement} from '../runtime/models/requirement.ts'
import type {EvaluationModel, Grader} from './scenario.ts'

export type ReviewPlan = Readonly<{root: string; models: Readonly<Record<string, EvaluationModel>>}>
export type CasePackage = Readonly<{rootDir: string; manifest: PackageManifest}>

export class ReviewerProviderRequired extends Error {}

export async function caseBundle(source: string, signal: AbortSignal): Promise<CasePackage> {
  signal.throwIfAborted()
  const rootDir = join(source, evaluationDirectory)
  return {rootDir, manifest: await readPackageManifest(rootDir)}
}

export async function evaluationProgram(pkg: CasePackage, targets: ReadonlyMap<string, string>, namespace: string,
  imports: Record<string, string>, directory: string, signal: AbortSignal, direct?: EvaluationModel, planned?: ReviewPlan) {
  const loader = new PackageStore(join(directory, '.packages'))
  const runners = RunnerRegistry.builtins()
  const entries = new Map<string, string>()
  const bindings = new Map<string, BindingDefinition>()
  const models: Record<string, EvaluationModel> = {}
  const selected = new Map<string, EvaluationModel & {kind: ModelKind}>()
  const ref = {kind: 'dir', path: pkg.rootDir} as const
  for (const [name, target] of targets) {
    const id = namespace + '/' + target
    const program = await preparePackageBindings({...pkg, ref}, target, id, signal, {
      loader, runners, namespace, imports,
      async model(choice) {
        const key = JSON.stringify(choice)
        const selection = (choice.provider && choice.model ? {provider: choice.provider, model: choice.model} : planned?.models[key] ?? direct)
        if (!selection) throw new ReviewerProviderRequired('Select a provider for the evaluation routine.')
        const {candidate} = LocalModels.direct(modelRequirement(choice.kind, selection), selection.provider)
        models[key] = {provider: candidate.provider, model: candidate.model}
        selected.set(candidate.id, {kind: choice.kind, ...models[key]})
        return candidate.id
      },
    })
    entries.set(name, id)
    for (const binding of program.bindings) bindings.set(binding.id, binding)
  }
  return {composition: {entries, bindings: [...bindings.values()]}, selected: [...selected.values()],
    plan: {root: entries.values().next().value ?? namespace, models}}
}

export function caseRoutine(pkg: CasePackage, entry: string, directory: string, role: 'scenario' | 'grade',
  signal: AbortSignal, direct?: EvaluationModel, planned?: ReviewPlan) {
  const main = pkg.manifest.main
  const target = pkg.manifest.entries?.[entry] ?? (main && (entry === 'main' || entry === splitTarget(main).exportName) ? main : undefined)
  if (!target) throw new Error('Unknown evaluation entry: ' + entry)
  const imports: Record<string, string> = role === 'scenario' ? {subject: 'evaluation.subject', record: 'evaluation.record'} : {}
  return evaluationProgram(pkg, new Map([[entry, target]]), 'case/' + role, imports, directory, signal, direct, planned)
}

export async function prepareReviewer(grader: Grader, directory: string, signal: AbortSignal, selections?: readonly EvaluationModel[], direct?: EvaluationModel) {
  if (!grader.routines) return
  const files = await grader.routines(signal, selections)
  const rootDir = await mkdtemp(join(directory, '.review-'))
  const targets = new Map<string, string>()
  for (const [file, text] of Object.entries(files)) {
    const target = normalizeRelativePath(file)
    const name = target.replace(/\.md$/, '')
    await mkdir(dirname(join(rootDir, target)), {recursive: true})
    await writeFile(join(rootDir, target), text, {signal})
    targets.set(name, target)
  }
  return evaluationProgram({manifest: {entries: Object.fromEntries(targets)}, rootDir}, targets, 'review/' + grader.id, {}, directory, signal, direct)
}
