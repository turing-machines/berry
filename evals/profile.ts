import {readFile, writeFile} from 'node:fs/promises'
import {dirname, isAbsolute, join, resolve} from 'node:path'
import {parse, stringify} from 'yaml'

export type EvaluationProfile = Readonly<{models: 'deepseek-flash'; budgetUSD: string}>
export const nightlyConnections = ['openrouter-deepseek-v4.1-flash', 'openrouter-deepseek-v4.1-flash-stream', 'openrouter-jev'] as const

// Select models before compilation and preparation. Never redirect an accepted
// binding. The generated assembly is retained with the independent trial.
export async function profileAssembly(path: string, directory: string, profile?: EvaluationProfile): Promise<string> {
  if (!profile) return path
  const original = resolve(path), data = parse(await readFile(original, 'utf8'))
  if (data.models) {
    const old: string[] = data.models.connections
    const classifierOnly = old.every(name => name === 'openrouter-jev')
    const connections = classifierOnly ? ['openrouter-jev'] : [...nightlyConnections]
    data.models = {catalog: resolve(dirname(original), data.models.catalog), connections}
    data.permissions = [...data.permissions.filter((name: string) => !old.includes(name)), ...connections]
  }
  for (const item of data.packages ?? []) {
    if (item.package.startsWith('.') || isAbsolute(item.package)) item.package = resolve(dirname(original), item.package)
  }
  const destination = join(directory, 'evaluation-assembly.yaml')
  await writeFile(destination, stringify(data), {mode: 0o600})
  return destination
}
