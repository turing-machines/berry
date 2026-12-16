import {isDeepStrictEqual} from 'node:util'
import {catalog, key, latest, publish, read} from './revisions.mjs'

const object = (properties, required = []) => ({type: 'object', additionalProperties: false, properties, required})
const list = items => ({type: 'array', items})
const text = {type: 'string', minLength: 1}
const count = {type: 'integer', minimum: 0}
const id = {...text, pattern: '\\S'}
const optional = schema => ({...schema, type: [schema.type, 'null']})
const fields = {
  id, text, parent: optional(id), kind: optional(text), status: optional(text), owner: optional(text),
  when: optional(text), resources: optional(text), order: optional({type: 'number'}),
  criteria: optional(text), evidence: optional(list(text)), notes: optional(text),
  links: optional(list(object({relation: text, to: id}, ['relation', 'to']))),
}

function index(items) {
  const byId = new Map()
  for (const item of items) {
    if (typeof item.id !== 'string' || !item.id.trim() || typeof item.text !== 'string' || !item.text.trim())
      throw new Error('Each item needs an id and text. Check ' + item.id)
    if (byId.has(item.id)) throw new Error('Duplicate item ' + item.id)
    byId.set(item.id, item)
  }
  const verified = new Set()
  for (const item of items) {
    for (const link of item.links ?? []) if (!byId.has(link.to)) throw new Error('Missing link target ' + link.to + ' from ' + item.id)
    if (verified.has(item.id)) continue
    const path = new Set()
    let current = item
    while (current && !verified.has(current.id)) {
      if (path.has(current.id)) throw new Error('Parent cycle at ' + current.id)
      path.add(current.id)
      if (current.parent != null && !byId.has(current.parent)) throw new Error('Missing parent ' + current.parent + ' of ' + current.id)
      current = byId.get(current.parent)
    }
    for (const name of path) verified.add(name)
  }
  return byId
}

export const plan_edit = {
  description: 'Atomically edit a shared workspace plan. Use base 0 to create or its observed revision to revise. Supply items by stable id with text for new items. Omitted fields stay, null clears optional fields, arrays replace. Use parent for nesting, links for arbitrary named relations. Remove explicit IDs and repair references together, or replace the entire plan with items. All statuses and scopes can change. If committed is false, read the newer revision before deciding how to merge.',
  input: object({
    plan: key, base: count, reason: text, items: list(object(fields, ['id'])),
    remove: list(id), replace: {type: 'boolean'},
  }, ['plan', 'base']),
  async run({plan, base, reason, items = [], remove = [], replace = false}, ctx) {
    if (replace && remove.length) throw new Error('Use either replace or remove')
    const before = await read(ctx, plan, base)
    const after = replace ? new Map() : index(before.items)
    const seen = new Set()
    for (const name of remove) {
      if (!after.delete(name)) throw new Error('Missing item to remove ' + name)
      seen.add(name)
    }
    for (const patch of items) {
      if (seen.has(patch.id)) throw new Error('Conflicting edits for ' + patch.id)
      seen.add(patch.id)
      const item = {...after.get(patch.id)}
      for (const [field, value] of Object.entries(patch)) {
        if (!Object.hasOwn(fields, field)) throw new Error('Unknown field ' + field)
        if (value === null) delete item[field]
        else item[field] = value
      }
      after.set(patch.id, item)
    }
    const records = [...after.values()]
    index(records)
    if (isDeepStrictEqual(before.items, records)) throw new Error('No plan change')
    return publish(ctx, {plan, revision: base + 1, reason, items: records})
  },
}

function focus(items, {ids, depth = Infinity, linked}) {
  if (!ids) return
  const selected = new Set(ids)
  if (depth > 0) {
    const children = new Map()
    for (const item of items) {
      if (!item.parent) continue
      if (!children.has(item.parent)) children.set(item.parent, [])
      children.get(item.parent).push(item.id)
    }
    let frontier = ids
    for (let level = 0; level < depth && frontier.length; level++) {
      const next = []
      for (const name of frontier) for (const child of children.get(name) ?? []) {
        if (selected.has(child)) continue
        selected.add(child)
        next.push(child)
      }
      frontier = next
    }
  }
  if (!linked) return selected
  const related = new Set(selected)
  for (const item of items) for (const {to} of item.links ?? []) {
    if (selected.has(to)) related.add(item.id)
    if (selected.has(item.id)) related.add(to)
  }
  return related
}

export const plan_read = {
  description: 'List plan keys with {} or read a workspace plan at its latest or specified revision. Revision 0 is empty. Set since to see changes including removals and moves. Select ids with descendants (depth 0 for only those ids), linked for one hop in either direction, exact status, kind or owner, and query for text. Summary counts matching current items by their actual labels. Use revision with offset=next to page a stable view.',
  input: object({
    plan: key, revision: count, since: count, ids: list(id), depth: count, linked: {type: 'boolean'},
    status: text, kind: text, owner: text, query: text,
    view: {type: 'string', enum: ['summary', 'outline', 'items']}, offset: count, limit: {type: 'integer', minimum: 1},
  }),
  async run(input, ctx) {
    const {plan, since, view, offset = 0, limit = 32} = input
    if (!plan) {
      const plans = []
      let position = 0
      for await (const name of catalog(ctx)) {
        if (position++ < offset) continue
        if (plans.length === limit) return {plans, next: offset + limit}
        plans.push(name)
      }
      return {plans}
    }
    const revision = input.revision ?? await latest(ctx, plan)
    if (since > revision) throw new Error('since must not exceed the requested revision')
    const snapshot = await read(ctx, plan, revision)
    const current = index(snapshot.items)
    const previous = since === undefined ? undefined : (await read(ctx, plan, since)).items
    const prior = previous && index(previous)
    const scope = focus(snapshot.items, input)
    if (previous && scope) for (const name of focus(previous, input)) scope.add(name)
    const query = input.query?.toLowerCase()
    const counts = new Map(), items = []
    const changes = {added: 0, changed: 0, removed: 0}
    let matches = 0
    function include(item, change) {
      if (scope && !scope.has(item.id)) return
      for (const field of ['status', 'kind', 'owner']) if (input[field] && item[field] !== input[field]) return
      if (query && !Object.values(item).some(value => JSON.stringify(value).toLowerCase().includes(query))) return
      const status = item.status ?? null
      if (change) changes[change]++
      if (change !== 'removed') counts.set(status, (counts.get(status) ?? 0) + 1)
      if (matches++ < offset || view === 'summary' || items.length >= limit) return
      const {id, text, parent, kind, owner, order} = item
      const row = view === 'outline' ? {id, text, parent, kind, status, owner, order} : item
      items.push(change ? {...row, change} : row)
    }
    if (snapshot.items.some(item => item.order != null))
      snapshot.items.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity))
    for (const item of snapshot.items) {
      if (!prior) include(item)
      else if (!prior.has(item.id)) include(item, 'added')
      else if (!isDeepStrictEqual(prior.get(item.id), item)) include(item, 'changed')
    }
    if (prior) for (const item of prior.values()) if (!current.has(item.id)) include(item, 'removed')
    return {
      plan, revision, reason: snapshot.reason, total: current.size, matches, ...(prior && {changes}),
      statuses: Array.from(counts, ([status, count]) => ({status, count})),
      ...(view === 'summary' ? {} : {items, ...(offset + items.length < matches && {next: offset + items.length})}),
    }
  },
}
