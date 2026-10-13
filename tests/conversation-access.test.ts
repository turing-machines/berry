import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ConversationAccess} from '../clients/shared/conversation-access.ts'
import type {ConversationSettings} from '../clients/shared/api.ts'

const settings = (version: number, allowed: boolean): ConversationSettings => ({instanceId: 'conversation', title: 'Builder', version,
  preparation: 'selected', appliedPreparation: 'selected', permissions: allowed ? ['higgsfield.mcp'] : [],
  appliedPermissions: allowed ? ['higgsfield.mcp'] : [], status: 'applied',
  choices: [{id: 'higgsfield.mcp', title: 'Higgsfield', description: 'Provider tools', available: true}]})

test('conversation access captures its supplier observation', async t => {
  const current = settings(1, false)
  const access = new ConversationAccess({read: async () => current, select: async () => settings(2, true)})
  t.after(access.open())
  await access.refresh()
  const observed = access.snapshot()
  const permissions = current.permissions as string[]
  permissions.push('other.available-tool')
  assert.deepEqual(observed.settings?.permissions, [], 'A later supplier edit is not a new observation')
  assert.throws(() => {(access.snapshot() as {busy: boolean}).busy = true}, TypeError)
})

test('access notifications cannot enlarge a selected permission intent', async t => {
  const current = {...settings(1, false), choices: [...settings(1, false).choices,
    {id: 'other.available-tool', title: 'Other', description: 'Another available Tool', available: true}]}
  const writes: unknown[] = []
  const access = new ConversationAccess({read: async () => current, select: async (_version, permissions) => {
    writes.push([...permissions]); return settings(2, true)
  }})
  t.after(access.open())
  await access.refresh()
  const unsubscribe = access.subscribe(() => {
    const pending = access.snapshot().pending
    if (pending) Reflect.set(pending, pending.length, 'other.available-tool')
  })
  t.after(unsubscribe)
  await access.choose('higgsfield.mcp', true)
  assert.deepEqual(writes, [['higgsfield.mcp']], 'Only the explicitly chosen permission reaches the domain owner')
})

test('late reads cannot undo a confirmed selection; another view is observed without another write', async t => {
  let current = settings(1, false), nextRead: Promise<ConversationSettings> | undefined
  const writes: unknown[] = []
  const access = new ConversationAccess({read: async () => nextRead ?? current,
    select: async (version, permissions) => {writes.push({version, permissions}); return current = settings(2, true)}})
  t.after(access.open())
  await access.refresh()
  const late = Promise.withResolvers<ConversationSettings>()
  nextRead = late.promise
  const reading = access.refresh()
  await access.choose('higgsfield.mcp', true)
  late.resolve(settings(1, false)); await reading
  assert.equal(access.snapshot().settings?.version, 2)
  assert.deepEqual(writes, [{version: 1, permissions: ['higgsfield.mcp']}])
  nextRead = undefined; current = settings(3, false)
  await access.refresh()
  assert.equal(access.snapshot().settings?.version, 3)
  assert.deepEqual(access.snapshot().settings?.permissions, [])
  assert.equal(writes.length, 1)
})

test('an uncertain accepted selection is read back, never replayed, and closure ignores late replies', async t => {
  let current = settings(1, false), writes = 0
  const access = new ConversationAccess({read: async () => current, select: async () => {
    writes++; current = settings(2, true); throw Error('Acknowledgement lost')
  }})
  const close = access.open(); t.after(close)
  await access.refresh()
  await access.choose('higgsfield.mcp', true)
  assert.match(access.snapshot().error!, /Acknowledgement lost/)
  assert.equal(access.snapshot().settings?.version, 1)
  await access.choose('higgsfield.mcp', true)
  assert.equal(writes, 1, 'No uncertain write retry')
  await access.refresh()
  assert.equal(access.snapshot().settings?.version, 2)
  assert.equal(access.snapshot().error, undefined)
  close()
  current = settings(3, false)
  await access.refresh(); await access.choose('higgsfield.mcp', false)
  assert.equal(access.snapshot().settings?.version, 2)
  assert.equal(writes, 1)
})


test('retiring an access observation preserves its receipt across either ordering of a failed read', async () => {
  for (const failureBeforeClose of [true, false]) {
    const current = settings(1, true), late = Promise.withResolvers<ConversationSettings>()
    let nextRead: Promise<ConversationSettings> | undefined, writes = 0
    const access = new ConversationAccess({read: async () => nextRead ?? current,
      select: async () => {writes++; return settings(2, false)}})
    const close = access.open()
    await access.refresh()
    nextRead = late.promise
    const reading = access.refresh()
    if (!failureBeforeClose) close()
    late.reject(Error('The owning document was superseded'))
    await reading
    if (failureBeforeClose) {
      assert.match(access.snapshot().error!, /superseded/)
      close()
    }
    assert.deepEqual(access.snapshot(), {settings: current, busy: false})
    await access.choose('higgsfield.mcp', false)
    assert.equal(writes, 0, 'Retained presentation cannot issue a selection')
    nextRead = undefined
    const closeNext = access.open()
    await access.refresh()
    close()
    await access.choose('higgsfield.mcp', false)
    assert.equal(writes, 1, 'An old cleanup cannot retire a new observation')
    closeNext()
  }
})
