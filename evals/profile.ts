import {modelDefaults, modelConnection} from '../composition/model-defaults.ts'
import {readFile, writeFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {parse, stringify} from 'yaml'

export type EvaluationProfile = Readonly<{models?: 'configured'; budgetUSD: string}>
export const nightlyConnections = [modelDefaults.generation.request, modelDefaults.generation.stream, modelDefaults.toolSelection.request, modelDefaults.toolSelection.stream, modelDefaults.classification] as const

// Select models before compilation and preparation. Never redirect an accepted
// binding. The generated assembly is retained with the independent trial.
export async function profileAssembly(path: string, directory: string, profile?: EvaluationProfile): Promise<string> {
  if (!profile?.models) return path
  const original = resolve(path), data = parse(await readFile(original, 'utf8'))
  if (data.models) {
    const old: string[] = data.models.preference.map((id: string) => modelConnection(id))
    const classifierOnly = old.every(name => name === modelDefaults.classification)
    const connections = classifierOnly ? [modelDefaults.classification] : [...nightlyConnections]
    data.models = {preference: connections}
    data.permissions = [...data.permissions.map((id: string) => modelConnection(id)).filter((name: string) => !old.includes(name)), ...connections]
  }
  for (const item of Object.values(data.packages ?? {}) as {source?: string}[]) {
    if (item.source !== undefined) item.source = resolve(dirname(original), item.source)
  }
  const destination = join(directory, 'evaluation-assembly.yaml')
  await writeFile(destination, stringify(data), {mode: 0o600})
  return destination
}
