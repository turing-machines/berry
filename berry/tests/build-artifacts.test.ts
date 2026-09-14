import assert from "node:assert/strict"
import test from "node:test"
import { BuildArtifacts } from "../scripts/build-artifacts.ts"

test("build reuse trusts exact main push artifacts of the selected workflow, independently of sibling jobs", async t => {
  const workflow_run = { id: 1, head_branch: "main", head_repository_id: 42 }
  const artifacts = [
    { id: 1, name: "other", expired: false, workflow_run },
    { id: 2, name: "target", expired: true, workflow_run },
    { id: 3, name: "target", expired: false, workflow_run: { ...workflow_run, head_branch: "feature" } },
    { id: 4, name: "target", expired: false, workflow_run: { ...workflow_run, head_repository_id: 43 } },
    { id: 5, name: "target", expired: false },
    ...[6, 7, 8].map(id => ({ id, name: "target", expired: false, workflow_run: { ...workflow_run, id } })),
  ]
  const reads: string[] = []
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer test-token")
    const path = url.replace("https://api.github.com/repos/owner/project/", "")
    reads.push(path)
    if (path.startsWith("actions/artifacts?")) return Response.json({ artifacts })
    const id = Number(path.split("/").at(-1))
    return Response.json({ event: id === 6 ? "pull_request" : "push", path: `.github/workflows/${id === 7 ? "mobile" : "desktop"}.yml`, conclusion: "failure" })
  })
  assert.equal(await new BuildArtifacts("owner/project", "42", ".github/workflows/desktop.yml", "test-token").find("target"), "8")
  assert.deepEqual(reads.slice(1), ["actions/runs/6", "actions/runs/7", "actions/runs/8"])
  assert.equal(await new BuildArtifacts("owner/project", "42", ".github/workflows/mobile.yml", "test-token").find("target"), "7")
  assert.equal(await new BuildArtifacts("owner/project", "42", ".github/workflows/missing.yml", "test-token").find("target"), "")
})

test("artifact discovery does not treat a failed lookup as permission to rebuild", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response("unavailable", { status: 503 }))
  await assert.rejects(new BuildArtifacts("owner/project", "42", ".github/workflows/desktop.yml", "test-token").find("target"), /Artifact discovery failed \(503\)/)
})
