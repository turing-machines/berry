import assert from 'node:assert/strict'
import {rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {sessionHistory} from './session-history.ts'
import type {Value} from '../../runtime/memory/value.ts'
import type {TrialContext} from '../scenario.ts'
import {developerCLI} from './developer-cli.ts'

export async function cliPackage(context: TrialContext, name: string) {
  const project = await developerCLI(context)
  await project.byok()
  await rm(project.entrypoint)
  const routines = new Map<string, string>()
  const source = async (name: string, fields: object, body: string) => {
    routines.set(name, name + '.md')
    await writeFile(join(project.project, name + '.md'), '---\n' + stringify({name, ...fields}, {aliasDuplicateObjects: false}) + '---\n' + body + '\n')
  }
  const code = async (name: string, body: string) => {
    routines.set(name, name + '.mjs#' + name)
    await writeFile(join(project.project, name + '.mjs'), `export async function ${name}(input, ctx) {
      async function value(pending) {
        const outcome = await (await pending).wait()
        if (outcome.status !== 'completed') throw new Error(JSON.stringify(outcome))
        return outcome.value
      }
      ${body}
    }`)
  }
  return {source, code, env: project.env, async start() {
    const manifest = {name, entries: Object.fromEntries(routines)}
    await writeFile(project.manifest, JSON.stringify(manifest, null, 2) + '\n')
    await project.build()
    let host = await project.open()
    const retained: {name: string; request: string; input: Value; id: string; value: Value}[] = []
    return {async run(name: string, input: Value, request = name) {
      const binding = host.entries[name]
      assert.ok(binding, name)
      const events = await Array.fromAsync(host.client.startSession({binding, input, requestId: request, persist: true}, context.signal, {stream: true}))
      const first = events[0], last = events.at(-1)
      assert.ok(first?.type === 'admitted' && last?.type === 'outcome', name)
      await context.evidence.json('outcomes/' + request, last.value)
      const history = await Array.fromAsync(sessionHistory(host.client, first.value.sessionId, context.signal))
      await context.evidence.json('history/' + request, history)
      assert.equal(last.value.status, 'completed', name + ': ' + JSON.stringify(last.value))
      const calls = (child: string) => {
        const ids = new Set(history.filter(row => row.type === 'tool.call' && row.binding === host.entries[child]).map(row => row.call))
        return history.filter(row => ids.has(row.call) && row.type === 'tool.result' && row.outcome && typeof row.outcome === 'object'
          && 'status' in row.outcome && row.outcome.status === 'completed')
      }
      const value = last.value.value
      retained.push({name, request, input, id: first.value.sessionId, value})
      return {id: first.value.sessionId, value, calls}
    }, async reopen() {
      await host.stop()
      host = await project.open()
      assert.equal(new Set(retained.map(row => row.id)).size, retained.length)
      for (const row of retained) {
        const receipt = await host.client.startSession({binding: host.entries[row.name]!, input: row.input, requestId: row.request, persist: true}, context.signal)
        assert.equal(receipt.sessionId, row.id)
        assert.deepEqual((await host.client.readSession(row.id, context.signal)).call.outcome, {status: 'completed', value: row.value})
      }
      return retained.length
    }}
  }}
}
