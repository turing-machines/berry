import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const seed = new URL("../../seed/tools/", import.meta.url).pathname

/** Runs a seed program the way the machine does: JSON on stdin, cwd is
 * the workspace; returns the exit evidence. */
const call = (tool: string, input: unknown, cwd: string): Promise<Readonly<{ code: number; stdout: string; stderr: string }>> =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [join(seed, tool, "main")], { cwd, stdio: ["pipe", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (data: Buffer) => {
      stdout += data.toString("utf8")
    })
    child.stderr.on("data", (data: Buffer) => {
      stderr += data.toString("utf8")
    })
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }))
    child.stdin.end(JSON.stringify(input))
  })

const rig = async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-seed-tools-"))
  return { dir, close: () => rm(dir, { recursive: true, force: true }) }
}

const BARE_ID = `sha256:${"a".repeat(64)}`

test("§14.13 write_file refuses a bare block id as content — the mend teaches the graph: pointer", async () => {
  // The live class, twice on one tape: a model named an image's block id
  // as content and the bench received 71 bytes of text.
  const { dir, close } = await rig()
  try {
    const refused = await call("write_file", { file: "bg.png", content: BARE_ID }, dir)
    assert.equal(refused.code, 1)
    assert.ok(refused.stderr.includes("graph:<id>"), "the refusal names the pointer road")
    // the literal escape stands: a trailing newline writes the id text
    const literal = await call("write_file", { file: "id.txt", content: `${BARE_ID}\n` }, dir)
    assert.equal(literal.code, 0)
    assert.equal(await readFile(join(dir, "id.txt"), "utf8"), `${BARE_ID}\n`)
  } finally {
    await close()
  }
})

test("§14.13 edit_file refuses a bare block id as new — same class, same mend", async () => {
  const { dir, close } = await rig()
  try {
    const seeded = await call("write_file", { file: "page.html", content: "<body>OLD</body>\n" }, dir)
    assert.equal(seeded.code, 0)
    const refused = await call("edit_file", { file: "page.html", edits: [{ old: "OLD", new: BARE_ID }] }, dir)
    assert.equal(refused.code, 1)
    assert.ok(refused.stderr.includes("graph:<id>"), "the refusal names the pointer road")
    assert.equal(await readFile(join(dir, "page.html"), "utf8"), "<body>OLD</body>\n") // atomic: untouched
  } finally {
    await close()
  }
})
