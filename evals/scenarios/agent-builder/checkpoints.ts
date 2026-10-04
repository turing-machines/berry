import {mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'

// Long work is evaluated with a small allowance per invocation so that a real
// delivery must pass through checkpoints. The allowance lives in the builder's
// own connections (512 calls per position), not in the host, whose limit also
// bounds every public invocation of the delivered workflow: lowering the host
// limit instead cut a delivered workflow off at 64 calls on fourteen documents.
// The scenario therefore builds the shipped assembly over a copy of the shipped
// bundle whose connection allowances are scaled down. The copy is written to a
// writable directory of the trial and refers to the snapshot's shipped sources
// by absolute path; nothing else differs. tests/agent-builder.test.ts checks that.
export const checkpointAllowances = Object.freeze({
  512: (calls: number) => calls, 1536: (calls: number) => 3 * calls,
  520: (calls: number) => calls + 8, 1560: (calls: number) => 3 * calls + 24,
  640: (calls: number) => calls + 16, 1920: (calls: number) => 3 * calls + 48,
})

export function checkpointSources(calls: number, directory: string, sources = process.cwd()): Readonly<{assembly: string; bundle: string}> {
  const bundle = join(directory, `agent-builder-${calls}`), assembly = join(directory, `agent-builder-${calls}.yaml`)
  const shipped = (path: string) => resolve(sources, path)
  mkdirSync(bundle, {recursive: true})
  for (const name of readdirSync(shipped('bundles/agent-builder'))) {
    const content = readFileSync(shipped(join('bundles/agent-builder', name)), 'utf8')
    writeFileSync(join(bundle, name), name.endsWith('.md') ? scaleAllowances(content, calls)
      : name === 'manifest.yaml' ? content.replaceAll('manifest: ../', `manifest: ${shipped('bundles')}/`) : content)
  }
  writeFileSync(assembly, readFileSync(shipped('assemblies/agent-builder.yaml'), 'utf8')
    .replace(/^  catalog: models\.yaml$/m, `  catalog: ${shipped('assemblies/models.yaml')}`)
    .replace(/^    package: \.\.\/bundles\/agent-builder\/manifest\.yaml$/m, `    package: ./agent-builder-${calls}/manifest.yaml`))
  return {assembly, bundle}
}

// Every allowance number of the shipped bundle, scaled by its role; the markers
// are exact so that an unrelated number is never touched.
export function scaleAllowances(source: string, calls: number): string {
  return source.replace(/\b(calls|steps): (512|1536|520|1560|640|1920)\b/g, (_match, field: string, value: string) =>
    `${field}: ${checkpointAllowances[Number(value) as keyof typeof checkpointAllowances](calls)}`)
}
