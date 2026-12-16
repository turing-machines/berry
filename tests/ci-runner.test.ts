import {test} from 'node:test'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import assert from 'node:assert/strict'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {WebSocketServer} from 'ws'

test('CI jobs preserve registration identity, cleanup and writer exclusion', {skip: process.platform !== 'linux'}, async t => {
  // deploy/ci owns registration, native admission, isolation and usage capture.
  await promisify(execFile)('python3', ['-m', 'unittest', 'discover', '-s', 'deploy/ci', '-p', 'test_*.py'], {signal: t.signal})
})

test('CI notifications use the live thread state and remove only their own queued text', {skip: process.platform !== 'linux', timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-ci-queue-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const socketPath = join(directory, 'daemon.sock')
  await writeFile(join(directory, 'codex'), '#!/bin/sh\nprintf \'%s\\n\' \'' + JSON.stringify({status: 'running', socketPath}) + '\'\n', {mode: 0o755})
  const server = createServer(), sockets = new WebSocketServer({server})
  t.after(() => {sockets.close(); server.close()})
  const deleted: string[] = []
  sockets.on('connection', socket => socket.on('message', raw => {
    const request = JSON.parse(String(raw))
    let result: unknown = {}
    if (request.method === 'thread/read') result = {thread: {status: {type: 'active'}}}
    if (request.method === 'thread/queue/list') result = request.params.cursor ? {data: [
      {id: 'attachment', input: [{type: 'text', text: 'owned failure'}, {type: 'image', imageUrl: 'kept'}]},
    ], nextCursor: null} : {data: [
      {id: 'owned', input: [{type: 'text', text: 'owned failure'}]},
      {id: 'user', input: [{type: 'text', text: 'user request'}]},
    ], nextCursor: 'next'}
    if (request.method === 'thread/queue/delete') deleted.push(request.params.queuedSubmissionId)
    socket.send(JSON.stringify({id: request.id, result}))
  }))
  await new Promise<void>(resolve => server.listen(socketPath, resolve))
  const child = execFile(process.execPath, [resolve('deploy/ci/watch-thread.mjs')], {
    env: {...process.env, PATH: directory + ':' + process.env.PATH}, signal: t.signal,
  })
  const output = new Promise<string>((resolve, reject) => {
    let stdout = ''
    child.stdout!.on('data', value => {stdout += value})
    child.on('error', reject)
    child.on('exit', code => code === 0 ? resolve(stdout) : reject(new Error('Queue inspection exited ' + code)))
  })
  child.stdin!.end(JSON.stringify({thread: 'isolated-thread', messages: ['owned failure']}))
  assert.deepEqual(JSON.parse(await output), {idle: false, removed: 1})
  assert.deepEqual(deleted, ['owned'])
})
