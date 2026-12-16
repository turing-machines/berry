import assert from 'node:assert/strict'
import {request} from 'node:http'
import {test} from 'node:test'
import {chatGPTLogin} from '../adapters/models/openai/sign-in.ts'

function callback(url: URL): string {
  return url.searchParams.get('redirect_uri')! + '?state=' + url.searchParams.get('state') + '&code=example&client_id=fixture'
}

function visit(url: string, method = 'GET', headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const r = request(url, { method, headers: { 'sec-fetch-mode': 'navigate', ...headers }, signal: AbortSignal.timeout(2000) }, response => {
      response.resume(); resolve(response.statusCode!)
    })
    r.once('error', reject); r.end()
  })
}

test('native callback rejects wrong state, duplicate fields, wrong host, paths and subresources without consuming the attempt', async () => {
  const attempt = await chatGPTLogin('test-host')
  try {
    const page = new URL(attempt.url), target = callback(page)
    assert.equal(page.searchParams.has('code_verifier'), false)
    for (const [url, method, headers] of [
      [target.replace(page.searchParams.get('state')!, 'b'.repeat(43)), 'GET', {}],
      [target + '&code=' + 'a'.repeat(32), 'GET', {}], [target + '&state=duplicate', 'GET', {}],
      [target, 'POST', {}], [target.replace('/auth/callback', '/other'), 'GET', {}],
      [target, 'GET', { 'sec-fetch-mode': 'cors' }], [target, 'GET', { origin: 'https://attacker.example.test' }],
    ] as const) assert.equal(await visit(url, method, headers), 400)
    const wrongHost = await new Promise<number>((resolve, reject) => {
      const r = request(target, { headers: { host: 'attacker.example.test' } }, response => { response.resume(); resolve(response.statusCode!) })
      r.once('error', reject); r.end()
    })
    assert.equal(wrongHost, 400)
    attempt.close(); await assert.rejects(attempt.authenticated, /cancelled/)
    await assert.rejects(fetch(target, { signal: AbortSignal.timeout(2000) }))
  } finally { attempt.close() }
})

test('a provider refusal returned by the application ends the attempt at once; a forged one consumes nothing', async () => {
  const attempt = await chatGPTLogin('test-host')
  try {
    const page = new URL(attempt.url), refusal = (state: string) =>
      page.searchParams.get('redirect_uri')! + '?state=' + state + '&error=refused'
    assert.equal(await visit(refusal('b'.repeat(43))), 400)
    assert.equal(await visit(refusal(page.searchParams.get('state')!)), 409)
    await assert.rejects(attempt.authenticated, /not completed/)
  } finally { attempt.close() }
})
