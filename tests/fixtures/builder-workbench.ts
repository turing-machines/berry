import {mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import type {CodeRuntime} from '../../machine/code.ts'
import {buildFile} from '../../composition/build.ts'
import {builderMachine, candidate, observation, type Script} from './agent-builder.ts'
import {modelCalls} from './model-calls.ts'

export const sitePage = '<!doctype html>\n<html lang="en">\n<head><title>Sample site</title></head>\n<body><h1>Sample site</h1></body>\n</html>\n'

// The builder writes a page into the workspace through the real Computer and
// serves the candidate attached to its conversation; only inference is scripted.
// A journey may choose the page and answer the person's later messages.
export type WorkbenchOptions = Readonly<{page?: string; conversation?: Script['conversation']}>
export async function builderWorkbenchFixture(runtime?: CodeRuntime, options: WorkbenchOptions = {}) {
  const page = options.page ?? sitePage
  const cleanup: (() => unknown)[] = []
  const verification = Promise.withResolvers<void>()
  let root = ''
  const f = await builderMachine({after: callback => {cleanup.push(callback as () => unknown)}}, {
    ...(options.conversation ? {conversation: options.conversation} : {}),
    develop: (_round, _text, request) => {
      const results = modelCalls(request.messages).messages.filter((message: any) => message.role === 'tool')
      if (!results.length) return {call: 'computer.write_text', args: {path: 'sample/program/index.html', content: page}}
      if (results.length === 1) return {call: 'machine.service.serve', args: {name: 'Sample site', root, index: 'file:///index.html', scope: 'instance'}}
      return {answer: {...candidate({id: 'sample', version: 0, root}) as object, services: [JSON.parse(results[1].content).id]}}
    },
    verify: async () => {
      await verification.promise
      return {answer: observation('passed', 'Opened the served page and read its Sample site heading.')}
    }, evaluate: ['accepted'],
  }, runtime ? {runtime} : {})
  const source = join(f.directory, 'site')
  mkdirSync(source, {recursive: true})
  writeFileSync(join(source, 'package.yaml'), 'kind: agent\nname: test/delivered-sample\nversion: "1"\ntitle: Delivered sample\ndescription: Show the sample site.\nentry: delivered_sample\n'
    + 'resources:\n  - uri: file:///index.html\n    mimeType: text/html\n    path: index.html\n')
  writeFileSync(join(source, 'delivered_sample.md'), '---\nname: delivered_sample\ndescription: Return the supplied text.\nlanguage: javascript\ninput:\n  type: string\n---\nexport default function(input) { return input }\n')
  writeFileSync(join(source, 'index.html'), page)
  root = await f.machine.prepare(await buildFile(join(source, 'package.yaml')), [])
  const prepared = f.machine.installations.find(item => Object.hasOwn(item.agents, 'agent-builder'))!
  const entry = prepared.installation.exports.find(item => item.name === 'agent_builder')!
  return {...f, entry, releaseVerification: verification.resolve,
    close: async () => {verification.resolve(); for (const release of cleanup.reverse()) await release()}}
}
