import {test} from 'node:test'
import assert from 'node:assert/strict'
import {callablePresentation} from '../machine/control/callable-presentation.ts'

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
