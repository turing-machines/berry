import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {a2uiFixture} from '../../tests/fixtures/a2ui.ts'
import {mcpAppFixture} from '../../tests/fixtures/mcp-app.ts'

export default scenario({id: 'ui-protocols', version: '1', boundary: 'contract', modelMode: 'none', timeoutMs: 120000, evidenceBytes: 67108864,
  description: 'Finite A2UI and MCP Apps publish actual renderer documents, enforce action grants, retain exact retries and execute native State handlers without rendering inference.',
  async run(context) {
    for (const kind of ['a2ui', 'mcp-app'] as const) {
      const fixture = await (kind === 'a2ui' ? a2uiFixture() : mcpAppFixture())
      context.defer(kind, () => fixture.close())
      context.collect(kind, async () => context.evidence.save(kind + '/history.bundle', await fixture.machine.export(), 'application/json'))
      const {source} = await fixture.publish()
      const before = fixture.machine.executions.length
      const url = await fixture.ui.mount(source, kind)
      const response = await fetch(url, {signal: context.signal}), html = await response.text()
      assert.equal(response.status, 200)
      assert.match(html, kind === 'a2ui' ? /a2ui-root/ : /sandbox-proxy-ready/)
      assert.equal(fixture.machine.executions.length, before, 'Rendering starts no agent work')
      const input = kind === 'a2ui' ? {message: {version: 'v0.9.1', action: {name: 'save', surfaceId: 'notes', sourceComponentId: 'save',
        timestamp: '2026-10-05T00:00:00.000Z', context: {note: 'retained original', confirmed: true}}},
        metadata: {a2uiClientDataModel: {surfaces: {notes: {note: 'retained original', confirmed: true}}}}} : {note: 'retained original'}
      const action = await fixture.ui.surfaces.accept(source, 'save', input, 'same-action')
      assert.equal((await fixture.machine.run(action.executionId!)).status, 'completed')
      assert.equal((await fixture.ui.surfaces.accept(source, 'save', input, 'same-action')).executionId, action.executionId)
      await assert.rejects(fixture.ui.surfaces.accept(source, 'save', {note: 'changed'}, 'same-action'))
      await assert.rejects(fixture.ui.surfaces.accept(source, "machine.state.write", {key: 'escape'}, 'ungranted'), /not granted/)
      assert.deepEqual((await fixture.machine.state!.get('user', 'ui-notes')).value, [kind === 'a2ui' ? input : 'retained original'])
      assert.equal(fixture.machine.executions.length, before + 1)
      if (kind === 'mcp-app') {
        assert.match(response.headers.get('content-security-policy')!, /connect-src 'none'/)
        const mounted = await fixture.ui.resource.send({operation: 'mount', source, mount: 'initial'}, context.signal) as {initial: {toolInput: unknown}}
        assert.deepEqual(mounted.initial.toolInput, {arguments: {note: 'initial data'}})
      }
      await context.evidence.text(kind + '/document', html)
      await context.evidence.json(kind + '/result', {passed: true, action, state: await fixture.machine.state!.get('user', 'ui-notes')})
    }
  },
  graders: [{id: 'finite-ui-protocols', version: '1', required: true, async assess(evidence) {
    const passed = (await evidence.json<{passed: boolean}>('a2ui/result')).passed && (await evidence.json<{passed: boolean}>('mcp-app/result')).passed
    return {status: passed ? 'pass' : 'fail', explanation: 'Actual renderer admission, native action execution, immutable retry identity and refusal boundaries. This contract witness does not claim desktop visual acceptance or full upstream protocols.',
      evidence: ['a2ui/result', 'mcp-app/result', 'a2ui/history.bundle', 'mcp-app/history.bundle']}
  }}],
})
