import assert from "node:assert/strict"
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { once } from "node:events"
import { setTimeout as delay } from "node:timers/promises"
import test from "node:test"
import { DockerFileChannel } from "../adapters/computer/docker/docker-file-channel.ts"

// A real pipe peer allows framing, EOF and process exit to race as in Docker.
const peer = `
  const { createInterface } = require('node:readline');
  console.log(JSON.stringify({ready:true}));
  let count=0;
  (async()=>{for await (const line of createInterface({input:process.stdin})) {
    const {id,args}=JSON.parse(line);
    count++;
    if(args==='disconnect') { process.stderr.write('peer failure',()=>process.exit(1)); return; }
    if(args==='hold') await new Promise(resolve=>setTimeout(resolve,1000));
    if(args==='refuse') console.log(JSON.stringify({id,error:'refused'}));
    else if(args==='wrong-id') console.log(JSON.stringify({id:id+1,value:count}));
    else console.log(JSON.stringify({id,value:{pid:process.pid,count,args}}));
  }})().catch(()=>process.exit(1));
`
function fixture(t: test.TestContext) {
  const lifetime = new AbortController()
  const children: ChildProcessWithoutNullStreams[] = []
  const channel = new DockerFileChannel(() => {
    const child = spawn(process.execPath, ["-e", peer], { stdio: ["pipe", "pipe", "pipe"] })
    children.push(child)
    return child
  }, lifetime.signal)
  t.after(() => { lifetime.abort(); for (const child of children) child.kill("SIGKILL") })
  return { channel, children, lifetime }
}

test("file channel reuses one peer, preserves FIFO and keeps application refusals usable", async t => {
  const { channel, children } = fixture(t)
  const values = await Promise.all(Array.from({ length: 8 }, (_, i) => channel.request(i, 3000))) as { pid: number; count: number; args: number }[]
  assert.equal(children.length, 1)
  assert.deepEqual(values.map(value => value.count), [1, 2, 3, 4, 5, 6, 7, 8])
  assert.deepEqual(values.map(value => value.args), [0, 1, 2, 3, 4, 5, 6, 7])
  await assert.rejects(channel.request("refuse", 3000), /refused/)
  assert.equal((await channel.request("after refusal", 3000) as { count: number }).count, 10)
  const ended = once(children[0]!, "close")
  await ended
  await channel.request("after idle", 3000)
  assert.equal(children.length, 2, "idle EOF releases the peer and a later call opens a fresh one")
})

test("a lost or invalid reply fences later effects and never replays queued work", async t => {
  for (const command of ["disconnect", "wrong-id"]) {
    const { channel, children } = fixture(t)
    const first = channel.request(command, 3000)
    const queued = channel.request("must not run", 3000)
    const reason = command === "disconnect" ? /disconnected \(exit 1, signal null\): peer failure/ : /unexpected Docker file response/
    await Promise.all([assert.rejects(first, reason), assert.rejects(queued, reason)])
    await assert.rejects(channel.request("new effect", 3000), error => {
      assert.match((error as Error).message, /uncertain/)
      assert.match((error as Error).message, reason, "the fence preserves the initial failure")
      return true
    })
    assert.equal(children.length, 1)
  }
})

test("unsent request expiry cannot poison the active channel; overflow and cancellation settle", async t => {
  const { channel, children, lifetime } = fixture(t)
  await channel.request("warm", 3000)
  const active = channel.request("hold", 3000)
  await assert.rejects(channel.request("expires unsent", 20), /timed out/)
  assert.equal((await active as { count: number }).count, 2)
  assert.equal((await channel.request("after expiry", 3000) as { count: number }).count, 3)
  const held = Array.from({ length: 8 }, () => channel.request("hold", 3000))
  const settled = Promise.all(held.map(value => assert.rejects(value, /abort/)))
  await assert.rejects(channel.request("overflow", 3000), /bound/)
  lifetime.abort()
  await settled
  assert.equal(children.length, 1)
})

test("a sent request timeout is uncertain even if the peer later replies", async t => {
  const { channel, children } = fixture(t)
  await channel.request("warm", 3000)
  await assert.rejects(channel.request("hold", 20), /timed out/)
  await delay(30)
  await assert.rejects(channel.request("do not replay", 3000), /uncertain/)
  assert.equal(children.length, 1)
})

test("new work can open a fresh channel after the old handler's maximum lifetime", async t => {
  const { channel, children } = fixture(t)
  let now = performance.now()
  t.mock.method(performance, "now", () => now)
  await assert.rejects(channel.request("disconnect", 3000))
  await assert.rejects(channel.request("too early", 3000), /uncertain/)
  now += 62_001
  const fresh = await channel.request("fresh effect", 3000) as { count: number; args: string }
  assert.deepEqual({ count: fresh.count, args: fresh.args }, { count: 1, args: "fresh effect" })
  assert.equal(children.length, 2, "only the new request runs; the failed effect is never replayed")
})

// dev tape 2026-09-23 06:38:57–06:39:33: four exec lines were refused "awaiting the previous handler's deadline"
// with no time named, each at once, while the fence stood for a minute.
test("a fenced channel's refusal says in how many seconds it frees", async t => {
  const { channel } = fixture(t)
  let now = performance.now()
  t.mock.method(performance, "now", () => now)
  await assert.rejects(channel.request("disconnect", 3000))
  await assert.rejects(channel.request("too early", 3000), /^Error: Docker file channel frees in 62 s, when the handler of an earlier request is past its deadline; that request's effect is uncertain: Docker file channel disconnected/)
  now += 40_500
  await assert.rejects(channel.request("still early", 3000), /^Error: Docker file channel frees in 22 s,/)
})

test("a delayed timer cannot admit expired queued work or report late success", async t => {
  const { channel, children } = fixture(t)
  let now = performance.now()
  t.mock.method(performance, "now", () => now)
  await channel.request("warm", 3000)
  const active = assert.rejects(channel.request("hold", 3000), /timed out/)
  const queued = assert.rejects(channel.request("expired before dispatch", 3000), /timed out/)
  now += 4000
  await Promise.all([active, queued])
  const next = await channel.request("after known completion", 3000) as { count: number }
  assert.equal(next.count, 3, "the expired queued effect never reached the peer")
  assert.equal(children.length, 1, "a valid late reply confirms the old handler ended")
})
