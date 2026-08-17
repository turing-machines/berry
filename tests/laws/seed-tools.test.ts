import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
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
    // the graph as application/octet-stream and its face showed a bare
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

test("file tools accept absolute paths inside the workspace and return one canonical relative name", async () => {
  const { dir, close } = await rig()
  try {
    await mkdir(join(dir, "nested"))
    const absolute = join(dir, "nested", "note.txt")
    const written = await call("write_file", { file: absolute }, dir, new TextEncoder().encode("before\n"))
    assert.equal(written.code, 0, written.stderr)
    assert.equal(JSON.parse(written.stdout.split("\n")[0]!).file, "nested/note.txt")

    const read = await call("read_file", { file: absolute }, dir)
    assert.equal(read.code, 0, read.stderr)
    assert.equal(JSON.parse(read.stdout).file, "nested/note.txt")

    const edited = await call("edit_file", { file: absolute, edits: [{ old: "before", new: "after" }] }, dir)
    assert.equal(edited.code, 0, edited.stderr)
    assert.ok(edited.stdout.includes('"path":"nested/note.txt"'))

    const pinned = await call("pin_file", { file: absolute }, dir)
    assert.equal(pinned.code, 0, pinned.stderr)
    assert.equal(JSON.parse(pinned.stdout.split("\n")[0]!).file, "nested/note.txt")
  } finally {
    await close()
  }
})

test("file tools reject symbolic-link escapes from the workspace", async () => {
  const { dir, close } = await rig()
  const outside = await mkdtemp(join(tmpdir(), "berry-seed-outside-"))
  try {
    await writeFile(join(outside, "secret.txt"), "outside\n")
    await symlink(outside, join(dir, "linked"), "dir")
    for (const [tool, input, payload] of [
      ["read_file", { file: "linked/secret.txt" }, undefined],
      ["edit_file", { file: "linked/secret.txt", edits: [{ old: "outside", new: "changed" }] }, undefined],
      ["pin_file", { file: "linked/secret.txt" }, undefined],
      ["write_file", { file: "linked/new.txt" }, new TextEncoder().encode("created")],
    ] as const) {
      const refused = await call(tool, input, dir, payload)
      assert.equal(refused.code, 1, tool)
      const report = JSON.parse(refused.stderr)
      assert.equal(report.operation.status, "error")
      assert.match(report.operation.message, /symbolic link/)
    }
    assert.equal(await readFile(join(outside, "secret.txt"), "utf8"), "outside\n")
    await assert.rejects(readFile(join(outside, "new.txt")), /ENOENT/)
  } finally {
    await close()
    await rm(outside, { recursive: true, force: true })
  }
})

test("bounded seed tools declare expected operation failures without masking implementation crashes", async () => {
  for (const tool of ["edit_file", "mcp_client", "pin_file", "read_file", "recall", "web_fetch", "web_search", "write_file"]) {
    const schema = JSON.parse(await readFile(join(seed, tool, "schema.json"), "utf8"))
    assert.equal(schema.exit, "operation", tool)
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
    assert.ok(invented.stderr.includes("sys_load") && invented.stderr.includes(id), "the hint carries the exact gesture and address")
    // a plain missing path keeps the generic teaching
    const missing = await call("read_file", { file: "no/such/file.txt" }, dir)
    assert.equal(missing.code, 1)
    assert.ok(missing.stderr.includes("sys_load its key or block id"))
  } finally {
    await close()
  }
})

test("§11.7 pin_file is the workspace-to-graph half — a program-made file lands as a TYPED envelope, and the twin type tables cannot drift", async () => {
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
    // a missing path names the neighbors — the hint is in the refusal
    const missing = await call("pin_file", { file: "f99.jpg" }, dir)
    assert.equal(missing.code, 1)
    assert.ok(missing.stderr.includes("f01.jpg"))
    // the TYPES tables are byte-identical across every program that pins
    // a path under a type — a drifted twin is a silent lie: edit_file
    // once carried 13 entries against write_file's 30, so an edited .png
    // pinned text/plain while a written one pinned image/png
    const typesOf = async (tool: string) => {
      const source = await readFile(join(seed, tool, "main"), "utf8")
      const line = source.split("\n").find((one) => one.includes("const TYPES = "))
      assert.ok(line !== undefined, `${tool} carries the TYPES table`)
      return line.trim()
    }
    const canonical = await typesOf("write_file")
    assert.equal(await typesOf("pin_file"), canonical)
    assert.equal(await typesOf("pin_tree"), canonical)
    assert.equal(await typesOf("edit_file"), canonical)
    // .cjs is JavaScript to edit_file's syntax gate, so the one table
    // must type it — a table without it pinned .cjs as text/plain
    assert.ok(canonical.includes("cjs: 'text/javascript'"), "the table types .cjs as JavaScript")
  } finally {
    await close()
  }
})

test("§11.10-11 pin_tree pins a workspace folder whole: one unit per file in byte path order, typed by the one table; refusals name the hint", async () => {
  const { dir, close } = await rig()
  try {
    await mkdir(join(dir, "pack", "scripts"), { recursive: true })
    await writeFile(join(dir, "pack", "SKILL.md"), "# know-how\n")
    await writeFile(join(dir, "pack", "scripts", "run.py"), "print('hi')\n")
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00])
    await writeFile(join(dir, "pack", "logo.png"), png)
    const pinned = await call("pin_tree", { dir: "pack" }, dir)
    assert.equal(pinned.code, 0)
    const lines = pinned.stdout.trim().split("\n")
    assert.deepEqual(JSON.parse(lines[0]!), { dir: "pack", files: 3, bytes: 28 })
    const units = lines.slice(1).map((line) => JSON.parse(line) as { path: string; mediaType: string })
    assert.deepEqual(
      units.map((unit) => unit.path),
      ["SKILL.md", "logo.png", "scripts/run.py"],
      "byte path order — host readdir order never decides",
    )
    assert.equal(units[1]!.mediaType, "image/png")
    assert.ok(lines[2]!.includes(Buffer.from(png).toString("base64")), "binary rides the base64 envelope")
    // refusals: a missing folder names the neighbors, a file names
    // pin_file, an empty folder pins nothing, a symlink names the hint
    const missing = await call("pin_tree", { dir: "gone" }, dir)
    assert.equal(missing.code, 1)
    assert.ok(missing.stderr.includes("pack"), "the refusal names the neighbors")
    const file = await call("pin_tree", { dir: "pack/SKILL.md" }, dir)
    assert.equal(file.code, 1)
    assert.ok(file.stderr.includes("pin_file"), "a file names the single-file road")
    await mkdir(join(dir, "empty"))
    const empty = await call("pin_tree", { dir: "empty" }, dir)
    assert.equal(empty.code, 1)
    assert.ok(empty.stderr.includes("empty folder pins nothing"))
    await symlink(join(dir, "pack", "SKILL.md"), join(dir, "pack", "alias.md"))
    const linked = await call("pin_tree", { dir: "pack" }, dir)
    assert.equal(linked.code, 1)
    assert.ok(linked.stderr.includes("symbolic link"), "a symlink refuses with its hint")
    // the workspace fence holds for folders exactly as for files
    const outside = await call("pin_tree", { dir: ".." }, dir)
    assert.equal(outside.code, 1)
    assert.ok(outside.stderr.includes("escapes the Computer workspace"))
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
