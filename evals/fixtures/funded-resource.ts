import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {GatewayClient, type ChatSubmission, type ToolProfile} from '@berry/cloud-client/gateway'
import {fileChunkBytes, readFileReference} from '@berry/cloud-client/files'
import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../../components/contracts.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import {address, type Json} from '../../machine/memory/value.ts'
import {fileBytes, readFile, retainFile} from '../../machine/files.ts'

// An evaluation-only installed implementation. This deliberately uses public
// component and Cloud contracts; no Cloud server module enters the machine.
export class FundedResourceFixture extends Component<ComponentContribution> {
  readonly #client: GatewayClient
  readonly #profile: ToolProfile
  readonly #account: string
  constructor(client: GatewayClient, profile: ToolProfile, account: string) {
    super('funded-resource'); this.#client = client; this.#profile = profile; this.#account = account
  }
  async start(): Promise<ComponentContribution> {
    const client = this.#client, profile = this.#profile, account = this.#account, name = this.id + '.process'
    return {bind: ({content, state}) => {
      const recover: Tool['recover'] = async (_args, call) => {
        const saved = await state.get('operations', address(call.id)), request = saved.value as ChatSubmission | null
        if (!request) return undefined
        const replay = await client.recover(request, call.signal)
        if (replay.state !== 'complete' || replay.page?.phase !== 'settled') return {isError: true, content: {operation: request.id},
          retry: {kind: 'connection', mode: 'recover'}}
        assert.equal(replay.success, true)
        const file = readFileReference(JSON.parse(Buffer.from(replay.body).toString()).file)
        const retained = await retainFile(content.retain!, (async function* () {
          for (let at = 0; at < file.bytes; at += fileChunkBytes) yield await client.downloadFile(request.id, file, at, call.signal)
        })(), {mediaType: file.mediaType, filename: 'retained-result.bin'}, call.signal)
        assert.equal(retained.manifest.sha256, file.digest)
        return {isError: false, content: {file: retained.file, operation: request.id, account,
          quantities: Object.fromEntries(replay.page.lines.map(line => {assert.notEqual(line.charged, null); return [line.meter, line.charged!]})),
          accounting: {id: request.id, periodId: replay.page.periodId!, lines: replay.page.lines as unknown as Json}}}
      }
      return {value: {bindings: [{id: name, version: address({profile, account}), tool: {
        definition: {name, description: 'Use the explicitly funded original file operation',
          input: {type: 'object', required: ['file'], properties: {file: {type: 'object', required: ['$ref'], properties: {$ref: {type: 'string'}}, additionalProperties: false}}, additionalProperties: false},
          output: {type: 'object'}},
        metering: {descriptor: {funding: 'account-quota', source: account, observed_at: '2026-10-10', meters: profile.meters},
          estimate: () => Object.fromEntries(profile.meters.map(meter => [meter, '0'])),
          measure: result => {
            const value = result.content as {quantities?: Record<string, string>; accounting?: Json}
            return value.quantities && value.accounting ? {quantities: value.quantities, evidence: value.accounting} : undefined
          }},
        async execute(args, call) {
          assert.ok(call.memory)
          const manifest = readFile(await call.memory.get((args as {file: {$ref: string}}).file.$ref))
          const file = {id: randomUUID(), digest: manifest.sha256, bytes: manifest.bytes, mediaType: manifest.mediaType}
          const request = {id: randomUUID(), periodId: 'current', serviceRevision: profile.revision, input: JSON.stringify(file)}
          await state.set('operations', address(call.id), 0, request, call.signal)
          assert.equal((await client.submitTool(request, call.signal)).phase, 'reserved')
          let at = 0
          for await (const bytes of fileBytes(call.memory, manifest, 0, manifest.bytes, call.signal)) {
            await client.uploadFile(request.id, file, at, bytes, call.signal); at += bytes.byteLength
          }
          try {await client.submitTool(request, call.signal)} catch {call.signal.throwIfAborted()}
          // The original dispatch may have succeeded. Control may only call
          // recover(), which reads its original output; it cannot submit again.
          return {isError: true, content: {operation: request.id}, retry: {kind: 'connection', mode: 'recover'}} satisfies ToolResult
        }, recover,
      }}]}}
    }}
  }
}
