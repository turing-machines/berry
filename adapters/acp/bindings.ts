import {resultObject} from '../../runtime/linking/contract.ts'
import type {Executor} from '../../runtime/control/executor.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import {Content} from '../../runtime/memory/content.ts'
import type {Value} from '../../runtime/memory/value.ts'
import type {Logger} from '../../utils/log.ts'
import {isObject} from '../../utils/object.ts'
import type {ACPAccount} from './account.ts'

const name = {type: 'string', minLength: 1, maxLength: 256} as const
const session = {type: 'object', additionalProperties: false, required: ['account', 'scope', 'nativeId', 'cwd'],
  properties: {account: name, scope: {type: 'string', pattern: '^sha256:[a-f0-9]{64}$'}, nativeId: {type: 'string', minLength: 1, maxLength: 4096},
    cwd: {type: 'string', minLength: 1, maxLength: 8192}}} as const
const selection = {type: 'object', properties: {session}, required: ['session'], additionalProperties: false} as const
const account = {type: 'object', properties: {account: name}, required: ['account'], additionalProperties: false} as const
export const acpOperations = [
  {id: 'acp.accounts.list', output: resultObject({items: {type: 'array', items: resultObject({id: name, title: {type: 'string'}})}}),
    description: 'List the selected native ACP accounts without launching their agents.',
    input: {type: 'object', properties: {}, additionalProperties: false}},
  {id: 'acp.sessions.list', output: resultObject({supported: {type: 'boolean'}, items: {type: 'array', items: resultObject({session, title: {type: 'string'}, updatedAt: {type: 'string'}}, ['session'])}, next: {type: ['string', 'null']}}),
    description: 'Run session/list in the selected ACP profile and project. Use its returned cursor for the next page.',
    input: {...account, properties: {account: name, cursor: name}}},
  {id: 'acp.session.import', output: resultObject({session, updates: {type: 'integer'}}),
    description: 'Activate the selected native process to load its transcript into this call’s output. Completion confirms that all observed updates were delivered.',
    input: selection},
  {id: 'acp.session.open', output: resultObject({session}),
    description: 'Open a native conversation for this Berry session, or restore the original native session in its selected account and physical project.',
    input: {type: 'object', oneOf: [account, selection]}},
  {id: 'acp.session.prompt', output: resultObject({stopReason: {type: 'string'}}),
    description: 'Prompt the native session owned by this Berry session. Observe session/update and answer each explicitly granted request through its own input.',
    input: {...selection, properties: {session, prompt: {type: 'array', minItems: 1, maxItems: 128, items: {type: 'object'}}}, required: ['session', 'prompt']}},
] as const

function accountId(input: Value) {
  if (!isObject(input)) throw new Error('ACP operation requires an exact account or native session')
  const id = isObject(input.session) ? input.session.account : input.account
  if (typeof id !== 'string') throw new Error('Missing ACP account identity')
  return id
}

export function acpBindings(accounts: ReadonlyMap<string, ACPAccount>, log?: Logger): ReadonlyMap<string, BindingDefinition> {
  const selected = (input: Value) => accounts.get(accountId(input))
  const methods = {
    'acp.sessions.list': 'list',
    'acp.session.import': 'import',
    'acp.session.open': 'open',
    'acp.session.prompt': 'prompt',
  } as const
  const grants = [...accounts.values()].map(({placement}) => ({account: placement.id, scope: placement.scope, selection: placement.selection})).sort((a,b) => a.account.localeCompare(b.account))
  return new Map(acpOperations.map(operation => {
    const requirement = new Content({kind: operation.id}, 1024)
    const executor: Executor = {execute: async ctx => {
      log?.emit('trace', operation.id, {callId: ctx.id})
      if (operation.id === 'acp.accounts.list')
        return {status: 'completed', value: {items: [...accounts.values()].map(({placement: {id, title}}) => ({id, title}))}}
      const account = selected(ctx.input)
      if (!account) return {status: 'failed', value: {error: 'ACP account is outside this grant'}}
      return account[methods[operation.id]](ctx)
    }}
    if (operation.id !== 'acp.accounts.list') {
      executor.release = async (lifetime, signal, input) => {await selected(input)?.release(lifetime, signal)}
      executor.lookup = async (id, input, signal) => {
        // Recovery may retire this exact physical use, never resubmit the
        // original request. A process exit does not confirm its prompt outcome.
        await selected(input)?.recover(id, input, signal)
        return null
      }
    }
    return [requirement.ref, {...operation, body: {kind: operation.id, grants}, executor}]
  }))
}
