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

test("§17 Priors: identical edits listed twice read as 'replace both occurrences' — a shortfall succeeds and states the count", async () => {
  // The live tape: the model sent the same pair twice believing two
  // spawn sites, the file held one, and the sequential reading faulted
  // "edit 2 does not match" — from which the model confabulated a rule
  // that never existed and rewrote the file whole.
  const { dir, close } = await rig()
  try {
    const twice = (edits: unknown) => call("edit_file", { file: "d.js", edits }, dir)
    await writeFile(join(dir, "d.js"), "const a = spawn(x, { stdio: 'pipe' });\n")
    const pair = [
      { old: "stdio: 'pipe'", new: "stdin: 'ignore'" },
      { old: "stdio: 'pipe'", new: "stdin: 'ignore'" },
    ]
    const short = await twice(pair)
    assert.equal(short.code, 0, short.stderr)
    assert.equal(await readFile(join(dir, "d.js"), "utf8"), "const a = spawn(x, { stdin: 'ignore' });\n")
    assert.ok(short.stdout.includes('"asked":2'), "the shortfall is a stated fact, never a silent success")
    // two occurrences + two identical edits = both replaced, no fact needed
    await writeFile(join(dir, "d.js"), "spawn(a, { stdio: 'pipe' });\nspawn(b, { stdio: 'pipe' });\n")
    const both = await twice(pair)
    assert.equal(both.code, 0, both.stderr)
    assert.equal(await readFile(join(dir, "d.js"), "utf8"), "spawn(a, { stdin: 'ignore' });\nspawn(b, { stdin: 'ignore' });\n")
    assert.ok(!both.stdout.includes('"asked"'))
    // three occurrences exceed the two asked — the refusal states both counts
    await writeFile(join(dir, "d.js"), "spawn(a, { stdio: 'pipe' });\nspawn(b, { stdio: 'pipe' });\nspawn(c, { stdio: 'pipe' });\n")
    const excess = await twice(pair)
    assert.equal(excess.code, 1)
    assert.ok(excess.stderr.includes("3 places") && excess.stderr.includes("2 identical edits"), "the excess names both counts")
  } finally {
    await close()
  }
})

test("the path jail teaches the road: a host path outside the workspace refuses NAMING bash, in every file tool", async () => {
  // A live model asked read_file for /home/…/.claude/settings.json three
  // separate times across one tape, read the bare constraint, and once
  // invented a copy-edit-copy-back ritual — the refusal names the lawful
  // road now, at the point of failure.
  const { dir, close } = await rig()
  try {
    for (const [tool, input] of [
      ["read_file", { file: "/etc/hosts" }],
      ["edit_file", { file: "/etc/hosts", edits: [{ old: "a", new: "b" }] }],
      ["pin_file", { file: "/etc/hosts" }],
    ] as const) {
      const refused = await call(tool, input, dir)
      assert.equal(refused.code, 1, tool)
      assert.ok(refused.stderr.includes("bash"), `${tool} names the road`)
    }
    const write = await call("write_file", { file: "/etc/hosts" }, dir, new TextEncoder().encode("x"))
    assert.equal(write.code, 1)
    assert.ok(write.stderr.includes("bash"), "write_file names the road")
  } finally {
    await close()
  }
})

test("read_file answers a block-id-bearing path from the machine's knowledge: the exact sys_load gesture with the exact address", async () => {
  // The live tape: a model invented `stdin:daemon?block=sha256:…` as a
  // read_file path, read the generic teaching, and burned a pass before
  // finding sys_load on its own — the id was in the path all along.
  const { dir, close } = await rig()
  try {
    const id = `sha256:${"a".repeat(64)}`
    const invented = await call("read_file", { file: `stdin:daemon?block=${id}` }, dir)
    assert.equal(invented.code, 1)
    assert.ok(invented.stderr.includes("sys_load") && invented.stderr.includes(id), "the mend carries the exact gesture and address")
    // a plain missing path keeps the generic teaching
    const missing = await call("read_file", { file: "no/such/file.txt" }, dir)
    assert.equal(missing.code, 1)
    assert.ok(missing.stderr.includes("sys_load its key or block id"))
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

test("bash keeps a violent death honest: a signal-killed shell dies AS that signal with the death stated — never a synthetic exit 1", async () => {
  const { dir, close } = await rig()
  try {
    // The witness: a live model ran `pkill -f <its own pattern>` — the
    // -f match found the wrapping shell's own command line, the shell
    // died on SIGTERM before the commands after it, and the old exit
    // funnel reported a bare {"code":1,"signal":null}: the one fact
    // that explained everything, erased. `kill -TERM $$` is the same
    // death, self-inflicted deterministically.
    const outcome = await new Promise<Readonly<{ code: number | null; signal: string | null; stderr: string }>>((resolve) => {
      const child = spawn(process.execPath, [join(seed, "bash", "main")], { cwd: dir, stdio: ["pipe", "pipe", "pipe"] })
      let stderr = ""
      child.stderr.on("data", (data: Buffer) => {
        stderr += data.toString("utf8")
      })
      child.on("close", (code, signal) => resolve({ code, signal, stderr }))
      child.stdin.end(JSON.stringify({ command: "kill -TERM $$" }))
    })
    assert.equal(outcome.signal, "SIGTERM") // the record carries the signal, not a re-minted code
    assert.ok(outcome.stderr.includes("killed by SIGTERM"), "the death is stated where the model reads")
    assert.ok(outcome.stderr.includes("pkill"), "the usual killer is named at the point of use")
  } finally {
    await close()
  }
})

test("bash declares the exit-data lane — the command's status is the answer, and only a broken tool faults", async () => {
  const schema = JSON.parse(await readFile(join(seed, "bash", "schema.json"), "utf8"))
  assert.equal(schema.exit, "data")
  assert.ok(schema.description.includes("exit status rides the result as DATA"), "the lane is taught at the point of use")
})
