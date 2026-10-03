import assert from 'node:assert/strict'
import {mkdir, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import type {TrialContext} from '../../scenario.ts'
import type {MachineDriver} from '../../drivers/machine.ts'
import type {Json} from '../../../machine/memory/value.ts'

// Workflow scenarios give the builder sample inputs before development and
// evaluate the delivered workflow on different inputs written afterwards.
export async function writeFiles(context: TrialContext, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const target = join(context.workspace, path)
    await mkdir(dirname(target), {recursive: true})
    await writeFile(target, content)
  }
}

// One independent invocation of the delivered export through the public API.
export async function invokeWorkflow(context: TrialContext, driver: MachineDriver, root: string, entry: string, input: Json, request: string) {
  const execution = await driver.invoke(root, entry, input, request)
  const view = await driver.wait(execution)
  const calls = (await driver.api.calls(execution, context.signal)).calls.map(call => call.name)
  await context.evidence.json('runs/' + request, {input, outcome: view.outcome, calls})
  assert.equal(view.outcome?.status, 'completed', `${request}: ${JSON.stringify(view.outcome)}`)
  // A routine may return its declared JSON value or the same value as JSON text.
  const content = view.outcome!.content
  const value = typeof content === 'string' ? (() => { try { return JSON.parse(content) as Json } catch { return content } })() : content
  return {value, calls}
}

export const sorted = (values: Iterable<string>) => [...values].sort()
