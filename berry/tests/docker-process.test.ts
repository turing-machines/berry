import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import test from "node:test"
import { DockerProcess } from "../adapters/computer/docker/docker-resources.ts"

// The peer emits exit before acknowledging stop, as HostComputer may do. The
// consumer releases immediately on exit, closing the still-pending control reply.
const peer = `
  const { createInterface } = require('node:readline');
  if(process.argv[1]==='refused') {
    console.log(JSON.stringify({fatal:'launch refused'}));
    process.stdin.resume();
    process.stdin.on('end',()=>process.exit(0));
  } else {
  console.log(JSON.stringify({ready:{cwd:'/workspace',attached:false}}));
  const input=createInterface({input:process.stdin});
  input.on('line',line=>{
    const request=JSON.parse(line);
    if(request.op==='stop') {
      if(process.argv[1]==='disconnect') { process.exit(1); return; }
      console.log(JSON.stringify({event:{kind:'exit',code:null,signal:'SIGTERM',
        ...(process.argv[1]==='unknown'?{unknown:true}:{})}}));
    }
  });
  input.on('close',()=>process.exit(0));
  }
`

for (const outcome of ["observed", "unknown", "disconnect"]) {
  test(`Docker stop retains ${outcome} termination evidence across release`, { timeout: 5000 }, async t => {
    const child = spawn(process.execPath, ["-e", peer, outcome], { stdio: ["pipe", "pipe", "pipe"] })
    const lifetime = new AbortController()
    let fallbacks = 0
    const processHandle = new DockerProcess(child, "a".repeat(64) + ":0", lifetime.signal, () => {}, async () => { fallbacks++ })
    t.after(() => { processHandle.release(); child.kill("SIGKILL") })
    await processHandle.ready
    const stopped = processHandle.stop()
    for await (const event of processHandle.events()) {
      if (event.kind === "exit") {
        assert.equal(event.unknown === true, outcome !== "observed")
        assert.equal(processHandle.stop(), stopped, "a second stop joins the pending termination")
        processHandle.release()
      }
    }
    await stopped
    assert.equal(fallbacks, outcome === "observed" ? 0 : 1)
  })
}

test("an explicit Docker launch refusal does not authorize stopping the capsule", { timeout: 5000 }, async t => {
  const child = spawn(process.execPath, ["-e", peer, "refused"], { stdio: ["pipe", "pipe", "pipe"] })
  let fallbacks = 0
  const held = new DockerProcess(child, "a".repeat(64) + ":0", new AbortController().signal, () => {}, async () => { fallbacks++ })
  t.after(() => { held.release(); child.kill("SIGKILL") })
  await assert.rejects(held.ready, /launch refused/)
  await held.stop()
  assert.equal(fallbacks, 0)
})
