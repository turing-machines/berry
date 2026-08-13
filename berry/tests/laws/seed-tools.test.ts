import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const seed = new URL("../../seed/tools/", import.meta.url).pathname

/** Runs a seed program the way the machine does: JSON on stdin, cwd is
 * the workspace; returns the exit evidence. */
const call = (tool: string, input: unknown, cwd: string, payload?: Uint8Array): Promise<Readonly<{ code: number; stdout: string; stderr: string }>> =>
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
    if (payload === undefined) {
      child.stdin.end(JSON.stringify(input))
      return
    }
    // §14.13 payload framing: the input document line, then raw bytes
    child.stdin.write(`${JSON.stringify(input)}\n`)
    child.stdin.end(payload)
  })

const rig = async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-seed-tools-"))
  return { dir, close: () => rm(dir, { recursive: true, force: true }) }
}

const BARE_ID = `sha256:${"a".repeat(64)}`

test("§14.13 write_file reads the payload frame — text and binary land as the exact bytes", async () => {
  const { dir, close } = await rig()
  try {
    const utf8 = new TextEncoder()
    const text = await call("write_file", { file: "notes.txt" }, dir, utf8.encode("plain words\n"))
    assert.equal(text.code, 0)
    assert.equal(await readFile(join(dir, "notes.txt"), "utf8"), "plain words\n")
    assert.ok(text.stdout.includes('"text"'), "a text file rides a text envelope")
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff])
    const binary = await call("write_file", { file: "img/bg.png" }, dir, bytes)
    assert.equal(binary.code, 0)
    assert.deepEqual(new Uint8Array(await readFile(join(dir, "img/bg.png"))), bytes)
    assert.ok(binary.stdout.includes('"base64"'), "a binary file rides a base64 envelope")
    assert.ok(binary.stdout.includes("image/png"), "the extension names the type")
    // audio/video carry their true types — a written mp4 once re-entered
    // the graph as application/octet-stream and its screen faced a bare
    // artifact tile while the original block played
    const clip = await call("write_file", { file: "clips/demo.mp4" }, dir, new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]))
    assert.equal(clip.code, 0)
    assert.ok(clip.stdout.includes("video/mp4"), "a media extension names its playable type")
    // the program plane never reads addresses: a bare id as PAYLOAD is
    // literal bytes — the pointer reading is the machine's, before the pipe
    const verbatim = await call("write_file", { file: "id.txt" }, dir, utf8.encode(BARE_ID))
    assert.equal(verbatim.code, 0)
    assert.equal(await readFile(join(dir, "id.txt"), "utf8"), BARE_ID)
  } finally {
    await close()
  }
})

test("§11.7 pin_file is the bench-to-graph half — a program-made file lands as a TYPED envelope, and the twin type tables cannot drift", async () => {
  const { dir, close } = await rig()
  try {
    // a program (not write_file) made this file — a transform's output;
    // a live line extracted video frames and had no road to its own eyes
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])
    await writeFile(join(dir, "f01.jpg"), jpeg)
    const pinned = await call("pin_file", { file: "f01.jpg" }, dir)
    assert.equal(pinned.code, 0)
    assert.ok(pinned.stdout.includes('"base64"'), "binary rides the base64 envelope")
    assert.ok(pinned.stdout.includes("image/jpeg"), "the extension names the type")
    assert.ok(pinned.stdout.includes(Buffer.from(jpeg).toString("base64")), "the exact bytes ride")
    await writeFile(join(dir, "notes.md"), "# pinned\n")
    const text = await call("pin_file", { file: "notes.md" }, dir)
    assert.equal(text.code, 0)
    assert.ok(text.stdout.includes('"text"') && text.stdout.includes("text/markdown"))
    // a missing path names the neighbors — the mend is in the refusal
    const missing = await call("pin_file", { file: "f99.jpg" }, dir)
    assert.equal(missing.code, 1)
    assert.ok(missing.stderr.includes("f01.jpg"))
    // the twin TYPES tables are byte-identical — write_file and pin_file
    // must pin a path under one type, and a drifted twin is a silent lie
    const typesOf = async (tool: string) => {
      const source = await readFile(join(seed, tool, "main"), "utf8")
      const line = source.split("\n").find((one) => one.includes("const TYPES = "))
      assert.ok(line !== undefined, `${tool} carries the TYPES table`)
      return line.trim()
    }
    assert.equal(await typesOf("pin_file"), await typesOf("write_file"))
  } finally {
    await close()
  }
})
