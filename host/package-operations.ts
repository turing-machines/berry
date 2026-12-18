import type {InvocationContext} from '../runtime/control/executor.ts'
import {packageDescriptions, type DescriptionOptions} from './package-linker.ts'
import {failure} from '../runtime/control/outcome.ts'
import {resultObject, type Schema} from '../runtime/linking/contract.ts'
import type {Value} from '../runtime/memory/value.ts'
import {Facilities} from './facilities.ts'
import type {DeploymentRecord, PackagePage} from '../server/routes.ts'
import type {PackageRegistry} from './package-registry.ts'

export const packageListId = 'package.list'
export const packageReadId = 'package.read'
export const packageRunId = 'package.run'
export const packageDeployId = 'package.deploy'
export const packageRollbackId = 'package.rollback'
export const packageRemoveId = 'package.remove'
export const packageHistoryId = 'package.history'

type Run = {name: string; entry?: string; input?: Value; persist?: boolean; title?: string}

type List = {after?: string | null; limit?: number; runnable?: boolean}
type PackageOperationsHost = Readonly<{
  registry: PackageRegistry
  descriptions(signal: AbortSignal): DescriptionOptions
  list(options: List, signal: AbortSignal): Promise<PackagePage>
  deploy(name: string, source: string, signal: AbortSignal): Promise<DeploymentRecord>
  rollback(name: string, deploymentId: number, signal: AbortSignal): Promise<DeploymentRecord>
  remove(name: string): boolean
  run(input: Run, ctx: InvocationContext): Promise<Value>
}>

const text = {type: 'string', minLength: 1}
const limit = {type: 'integer', minimum: 1, maximum: 200}
const deployment = {deploymentId: {type: 'integer', minimum: 1}, digest: text}
const installed = ({id, digest}: DeploymentRecord) => ({deploymentId: id, digest})

function operation<Input>(id: string, description: string, properties: Record<string, Schema>, required: string[], output: Schema,
  run: (input: Input, ctx: InvocationContext) => Value | Promise<Value>, observation = false) {
  return Facilities.bind(id, {description, input: {...resultObject(properties, required), additionalProperties: false}, output,
    executor: {...(observation && {observation: true as const}), async execute(ctx) {
      try {return {status: 'completed', value: await run(ctx.input as Input, ctx)}}
      catch (error) {return {status: 'failed', value: failure(error)}}
    }},
  })[1]
}

export function packageOperations(host: PackageOperationsHost) {
  return [
    operation<List>(packageListId, 'List installed packages. Set runnable to true to list packages you can start by name alone.',
      {after: {type: ['string', 'null']}, limit, runnable: {type: 'boolean'}}, [],
      resultObject({items: {type: 'array', items: resultObject({name: text, description: text}, ['name'])}, next: {type: ['string', 'null']}}),
      async (options, ctx) => {
        const {items, next} = await host.list(options, ctx.signal)
        return {items: items.map(({name, description}) => ({name, ...(description && {description})})), next}
      }, true),
    operation<{name: string}>(packageReadId, 'Read the installed digest and input schemas for the default and named entries.',
      {name: text}, ['name'], resultObject({digest: text, input: {type: 'object'}, entries: {type: 'object'}}, ['digest']),
      async ({name}, {signal}) => {
        const ref = host.registry.installed(name)
        const pkg = await host.registry.store.open(ref, signal)
        const {main, entries} = pkg.manifest
        const {describe, description} = packageDescriptions(host.descriptions(signal), signal)
        const targets = Object.values(entries ?? {})
        if (main) targets.push(main)
        await describe(targets.map(target => ({pkg, target})))
        const input = (target: string) => description(pkg, target, name).input
        return {digest: ref.sha256, ...(main && {input: input(main)}),
          ...(entries && {entries: Object.fromEntries(Object.entries(entries).map(([key, target]) => [key, input(target)]))})}
      }, true),
    operation<Run>(packageRunId, 'Start an installed package. Returns sessionId and, when available, the browser URL of the web interface.',
      {name: text, entry: text, input: {}, persist: {type: 'boolean'}, title: text}, ['name'],
      resultObject({sessionId: text, url: text}, ['sessionId']), host.run),
    operation<{name: string; source: string}>(packageDeployId, 'Deploy a local directory, archive or existing digest.',
      {name: text, source: text}, ['name', 'source'], resultObject(deployment),
      async ({name, source}, ctx) => installed(await host.deploy(name, source, ctx.signal))),
    operation<{name: string; deploymentId: number}>(packageRollbackId, 'Restore a deployment from package history.',
      {name: text, deploymentId: deployment.deploymentId}, ['name', 'deploymentId'], resultObject(deployment),
      async ({name, deploymentId}, ctx) => installed(await host.rollback(name, deploymentId, ctx.signal))),
    operation<{name: string}>(packageRemoveId, 'Remove an installed package.',
      {name: text}, ['name'], resultObject({removed: {type: 'boolean'}}), ({name}) => ({removed: host.remove(name)})),
    operation<{name: string; before?: number | null; limit?: number}>(packageHistoryId, 'List deployments, newest first.',
      {name: text, before: {type: ['integer', 'null'], minimum: 1}, limit}, ['name'],
      resultObject({items: {type: 'array', items: resultObject({...deployment, createdAt: {type: 'integer'}, active: {type: 'boolean'}})},
        next: {type: ['integer', 'null']}}),
      ({name, ...options}) => {
        const {items, next} = host.registry.history(name, options)
        return {items: items.map(record => ({...installed(record), createdAt: record.createdAt, active: record.active})), next}
      }, true),
  ]
}
