import {test} from 'node:test'
import assert from 'node:assert/strict'
import {callablePresentation} from '../machine/control/callable-presentation.ts'
import {agentPermissionsFixture, initialPermissions} from './fixtures/agent-permissions.ts'

test('catalog filters expose retained platform, provider and model owners without changing access', async t => {
  const f = await agentPermissionsFixture(undefined, undefined, undefined, undefined, 1)
  t.after(() => f.close())
  const before = f.machine.revision
  const settings = await f.agents.settings(f.id)
  assert.equal(settings.choices.find(item => item.id === initialPermissions.find(id => id !== 'openrouter-haiku'))?.presentation?.category, 'platform')
  assert.equal(settings.choices.find(item => item.id === 'higgsfield.mcp')?.presentation?.category, 'components')
  assert.equal(settings.choices.find(item => item.id === 'openrouter-haiku')?.presentation?.category, 'models')
  assert.equal(f.machine.revision, before)
  assert.equal(f.requests.length, 0)
  assert.deepEqual(f.effects, [])
})

test('displaying retained platform names never changes exact Targets or classifies similar component names as platform', () => {
  for (const [id, kind, category] of [['show_ui', 'tool', 'platform'], ['machine.ui.publish', 'tool', 'platform'],
    ['update_ui', 'tool', 'internal'], ['plugin.show_ui', 'tool', 'components'], ['show_ui_custom', 'tool', 'components'],
    ['show_ui', 'step', 'compositions']] as const) {
    const target = Object.freeze({id, kind, version: 'original', definition: Object.freeze({name: id, description: 'Original accepted definition'})})
    const before = JSON.stringify(target)
    assert.equal(callablePresentation(target).category, category)
    assert.equal(JSON.stringify(target), before)
  }
})
