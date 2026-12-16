import assert from 'node:assert/strict'
import {test} from 'node:test'
import {matchRoute, routePath, routes, type RouteId} from '../server/routes.ts'

test('every published operation round-trips through the SDK path and listener matcher', () => {
  const session = 'a/b%2Fc? №1'
  for (const id of Object.keys(routes) as RouteId[]) {
    const {method, path} = routes[id]
    if (path.includes(':view')) {
      const view = 'f'.repeat(64)
      assert.deepEqual(matchRoute(method, path.replace(':view', view).replace('*', 'index.html')), {id, view, session: ''})
      continue
    }
    const scoped = path.includes(':session')
    const address = routePath(id, scoped ? session : undefined)
    assert.deepEqual(matchRoute(method, address), {id, session: scoped ? session : ''})
    if (scoped) assert.throws(() => routePath(id), /Session identity is required/)
  }
  assert.equal(matchRoute('POST', '/applications/services/example/0'), undefined)
  assert.equal(matchRoute('GET', '/sessions//events'), undefined)
  assert.equal(matchRoute('GET', '/sessions/%'), undefined)
  assert.equal(matchRoute('GET', routePath('readSession', session) + '?extra=1'), undefined)
})
