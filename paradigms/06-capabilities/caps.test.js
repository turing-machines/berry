import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { chroot, grant, makeFileSystem, makeSealerPair, metered, readOnly, revocable } from './caps.js'

test('NO AMBIENT AUTHORITY: the module reaches nothing by itself', () => {
  const src = readFileSync(new URL('./caps.js', import.meta.url), 'utf8')
  assert.ok(!/from\s+'node:/.test(src), 'a capability module that imports power has already lost')
  assert.ok(!/process\.|globalThis/.test(src), 'ambient globals are ambient authority')
})

test('attenuation by verb: a read-only grant has no write to call', () => {
  const fs = makeFileSystem({ 'a.txt': 'hello' })
  const ro = readOnly(fs)
  assert.equal(ro.read('a.txt'), 'hello')
  assert.equal(ro.write, undefined, 'there is nothing to refuse — the verb does not exist')
})

test('attenuation by noun: a chroot grant cannot climb out', () => {
  const fs = makeFileSystem({ 'home/a.txt': 'mine', 'etc/secret': 'not yours' })
  const home = chroot(fs, 'home')
  assert.equal(home.read('a.txt'), 'mine')
  assert.throws(() => home.read('../etc/secret'), /outside the grant/)
  assert.deepEqual(home.list(), ['a.txt'], 'it cannot even SEE the rest')
})

test('attenuation by use: a metered grant runs out', () => {
  const fs = makeFileSystem({ 'a.txt': 'x' })
  const twice = metered(readOnly(fs), 2)
  twice.read('a.txt')
  twice.read('a.txt')
  assert.throws(() => twice.read('a.txt'), /grant exhausted after 2 uses/)
})

test('revocation: you cannot un-give a reference, so you give a forwarder', () => {
  const fs = makeFileSystem({ 'a.txt': 'x' })
  const [cap, revoke] = revocable(readOnly(fs))
  assert.equal(cap.read('a.txt'), 'x')
  revoke()
  assert.throws(() => cap.read('a.txt'), /revoked/)
  assert.equal(fs.read('a.txt'), 'x', 'the raw power is untouched — only the forwarder died')
})

test('a sealed value passes THROUGH untrusted code unread', () => {
  const { seal, unseal } = makeSealerPair()
  const other = makeSealerPair()
  const box = seal('the real token')
  // The courier can carry it and cannot open it.
  const courier = (b) => ({ carried: b, sawContents: Object.values(b).includes('the real token') })
  const out = courier(box)
  assert.equal(out.sawContents, false)
  assert.equal(unseal(out.carried), 'the real token')
  assert.throws(() => other.unseal(box), /not my box/, 'another sealer cannot open it either')
})

test('AMPLIFICATION IS IMPOSSIBLE: you can only hand what you hold', () => {
  const fs = makeFileSystem({ 'a.txt': 'x' })
  const mine = { read: fs.read }
  assert.deepEqual(Object.keys(grant(mine, ['read'])), ['read'])
  assert.throws(() => grant(mine, ['write']), /you do not hold "write" — yours: read/)
})

test('a grant is a reference, not a copy — the granter stays in the loop', () => {
  const fs = makeFileSystem({ 'a.txt': 'v1' })
  const [cap, revoke] = revocable(readOnly(fs))
  const handed = grant({ read: cap.read }, ['read'])
  fs.write('a.txt', 'v2')
  assert.equal(handed.read('a.txt'), 'v2', 'the callee follows the granter, it does not snapshot')
  revoke()
  assert.throws(() => handed.read('a.txt'), /revoked/, 'and the granter can still cut it off')
})
