import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

/**
 * The seeded file tools, run exactly as the Computer runs them: JSON on
 * stdin, workspace-relative paths against cwd, JSON on stdout, a fault on
 * stderr with a non-zero exit. These witnesses pin the tool CONTRACT the
 * coding-agent field converged on — exact match, uniqueness or all,
 * ordered atomic multi-edit, evidence-bearing acks — so the semantics
 * cannot drift under a rewrite of the scripts.
 */
const SEED_TOOLS = resolve(import.meta.dirname, "..", "..", "seed", "tools")

type ToolAnswer = Readonly<{ status: number | null; out?: { [k: string]: unknown }; error?: string }>

const runTool = (tool: string, workspace: string, input: unknown): ToolAnswer => {
  const result = spawnSync(process.execPath, [join(SEED_TOOLS, tool, "main")], {
    cwd: workspace,
    input: JSON.stringify(input),
    encoding: "utf8",
  })
  // The summary is the FIRST stdout line, exactly as the machine frames
  // it; the file frame that follows (the write's own bytes entering the
  // graph) is the files framing's cargo, not part of the summary.
  const summary = result.stdout.split("\n")[0] ?? ""
  return {
    status: result.status,
    ...(summary !== "" ? { out: JSON.parse(summary) as { [k: string]: unknown } } : {}),
    ...(result.stderr !== "" ? { error: (JSON.parse(result.stderr) as { error: string }).error } : {}),
  }
}

const workspaceWith = async (files: Readonly<{ [path: string]: string }>): Promise<string> => {
  const workspace = await mkdtemp(join(tmpdir(), "berry-tools-"))
  for (const [name, content] of Object.entries(files)) await writeFile(join(workspace, name), content, "utf8")
  return workspace
}

test("several edits land in one call, in order, each against the previous result", async () => {
  const workspace = await workspaceWith({ "app.txt": "const a = 1\nconst b = 2\nconst c = 3\n" })
  const answer = runTool("edit_file", workspace, {
    file: "app.txt",
    edits: [
      { old: "const a = 1", new: "const alpha = 1" },
      // Matches only AFTER the first edit applied: the order is the law.
      { old: "alpha = 1", new: "alpha = 10" },
      { old: "const c = 3\n", new: "" },
    ],
  })
  assert.equal(answer.status, 0, answer.error)
  assert.equal(await readFile(join(workspace, "app.txt"), "utf8"), "const alpha = 10\nconst b = 2\n")
  const edits = answer.out!["edits"] as { replacements: number; line: number }[]
  assert.equal(edits.length, 3)
  assert.deepEqual(edits.map((edit) => edit.replacements), [1, 1, 1])
  // The snippet shows the file as it now stands, numbered from 1.
  assert.match(String(answer.out!["snippet"]), /1\tconst alpha = 10/)
})

test("a failing edit names its index and leaves the file untouched", async () => {
  const before = "one\ntwo\nthree\n"
  const workspace = await workspaceWith({ "notes.txt": before })
  const answer = runTool("edit_file", workspace, {
    file: "notes.txt",
    edits: [
      { old: "one", new: "ONE" },
      { old: "never there", new: "x" },
    ],
  })
  assert.equal(answer.status, 1)
  assert.match(answer.error!, /edit 2 of 2/)
  assert.match(answer.error!, /file unchanged/)
  // Atomic: the first edit's success was rolled into nothing.
  assert.equal(await readFile(join(workspace, "notes.txt"), "utf8"), before)
})

test("ambiguity teaches the lines; all replaces every match; expect asserts the count", async () => {
  const workspace = await workspaceWith({ "dup.txt": "x = 1\nkeep\nx = 1\n" })
  const vague = runTool("edit_file", workspace, { file: "dup.txt", edits: [{ old: "x = 1", new: "x = 2" }] })
  assert.equal(vague.status, 1)
  assert.match(vague.error!, /matches 2 places at lines 1, 3/)
  assert.match(vague.error!, /all=true/)

  const wrong = runTool("edit_file", workspace, {
    file: "dup.txt",
    edits: [{ old: "x = 1", new: "x = 2", all: true, expect: 3 }],
  })
  assert.equal(wrong.status, 1)
  assert.match(wrong.error!, /matches 2 places, expect=3/)
  assert.equal(await readFile(join(workspace, "dup.txt"), "utf8"), "x = 1\nkeep\nx = 1\n")

  const bulk = runTool("edit_file", workspace, {
    file: "dup.txt",
    edits: [{ old: "x = 1", new: "x = 2", all: true, expect: 2 }],
  })
  assert.equal(bulk.status, 0, bulk.error)
  assert.equal((bulk.out!["edits"] as { replacements: number }[])[0]!.replacements, 2)
  assert.equal(await readFile(join(workspace, "dup.txt"), "utf8"), "x = 2\nkeep\nx = 2\n")
})

test("old equal to new asserts inside a batch, and the batch still applies", async () => {
  const workspace = await workspaceWith({ "mix.txt": "alpha\nbeta\n" })
  const answer = runTool("edit_file", workspace, {
    file: "mix.txt",
    edits: [
      { old: "alpha", new: "alpha" },
      { old: "beta", new: "gamma" },
    ],
  })
  assert.equal(answer.status, 0, answer.error)
  const edits = answer.out!["edits"] as { replacements: number; noop?: boolean }[]
  assert.equal(edits[0]!.noop, true)
  assert.equal(edits[0]!.replacements, 0)
  assert.equal(edits[1]!.replacements, 1)
  assert.equal(await readFile(join(workspace, "mix.txt"), "utf8"), "alpha\ngamma\n")
})

test("a replacement holding dollar patterns lands verbatim", async () => {
  // The corruption class String.replace carries: $& and $' are INTERPRETED
  // in its replacement argument, and code merely containing dollar signs
  // came out mangled while the ack reported success.
  const workspace = await workspaceWith({ "money.js": "const price = VALUE\n" })
  const literal = "`$&${cost}$'`"
  const answer = runTool("edit_file", workspace, { file: "money.js", edits: [{ old: "VALUE", new: literal }] })
  assert.equal(answer.status, 0, answer.error)
  assert.equal(await readFile(join(workspace, "money.js"), "utf8"), `const price = ${literal}\n`)
})

test("an edit that would break a previously valid file is refused; a broken file stays editable", async () => {
  const workspace = await workspaceWith({
    "data.json": '{"count": 1}\n',
    "app.mjs": "export const one = () => 1\n",
    "wreck.js": "function ( { broken\n",
  })
  const breaks = runTool("edit_file", workspace, { file: "data.json", edits: [{ old: '"count": 1}', new: '"count": 1' }] })
  assert.equal(breaks.status, 1)
  assert.match(breaks.error!, /syntax error/)
  assert.equal(await readFile(join(workspace, "data.json"), "utf8"), '{"count": 1}\n')

  const unbalances = runTool("edit_file", workspace, { file: "app.mjs", edits: [{ old: "() => 1", new: "() => {1" }] })
  assert.equal(unbalances.status, 1)
  assert.match(unbalances.error!, /syntax error/)
  assert.equal(await readFile(join(workspace, "app.mjs"), "utf8"), "export const one = () => 1\n")

  // A file that was ALREADY broken is not walled off from its repair.
  const mends = runTool("edit_file", workspace, { file: "wreck.js", edits: [{ old: "function ( { broken", new: "still ( { broken" }] })
  assert.equal(mends.status, 0, mends.error)
})

test("the spellings other harnesses trained into models are read", async () => {
  const workspace = await workspaceWith({ "prior.txt": "old way\nold way\n" })
  // Top-level single edit, Claude-schema spellings, bulk flag included.
  const answer = runTool("edit_file", workspace, {
    file: "prior.txt",
    old_string: "old way",
    new_string: "new way",
    replace_all: true,
  })
  assert.equal(answer.status, 0, answer.error)
  assert.equal(await readFile(join(workspace, "prior.txt"), "utf8"), "new way\nnew way\n")
})

test("a near-miss names the first differing line of the closest block", async () => {
  // THE LIVE TAPE: a five-edit batch failed on its fifth old text; the
  // hint listed "nearest lines" by word score, and the model spent two
  // reads comparing a line against itself — the real difference sat one
  // line lower. The fault now finds the closest WINDOW and states the
  // first divergence, both sides.
  const workspace = await workspaceWith({
    "game.js": "// Ghost movement\nfor (const g of ghosts) {\n  const speed = base * 1.5\n  step(g)\n}\n",
  })
  const answer = runTool("edit_file", workspace, {
    file: "game.js",
    edits: [
      {
        old: "// Ghost movement\nfor (const g of ghosts) {\n  const speed = base * 2.0\n  step(g)\n}",
        new: "moved()",
      },
    ],
  })
  assert.equal(answer.status, 1)
  assert.match(answer.error!, /closest block starts at line 1/)
  assert.match(answer.error!, /first differs at line 3/)
  assert.match(answer.error!, /base \* 2\.0/, "your text is shown")
  assert.match(answer.error!, /base \* 1\.5/, "and the file's")
})

test("read_file refuses binary with the lawful roads, names neighbours for a missing path, and clips honestly", async () => {
  const workspace = await workspaceWith({ "nebula-config.txt": "x" })
  await writeFile(join(workspace, "raw.bin"), Buffer.from([0x89, 0x00, 0x50, 0x4e]))
  const binary = runTool("read_file", workspace, { file: "raw.bin" })
  assert.equal(binary.status, 1)
  assert.match(binary.error!, /binary/)
  assert.match(binary.error!, /import_file/)

  const missing = runTool("read_file", workspace, { file: "nebula-config.json" })
  assert.equal(missing.status, 1)
  assert.match(missing.error!, /nearest by name: nebula-config\.txt/)

  const long = "a".repeat(1500)
  await writeFile(join(workspace, "wide.txt"), `${long}\n`, "utf8")
  const clipped = runTool("read_file", workspace, { file: "wide.txt" })
  assert.equal(clipped.status, 0)
  assert.match(String(clipped.out!["content"]), /\[\+500 chars\]/)
})

test("a rewrite states what it destroyed", async () => {
  const workspace = await workspaceWith({ "story.txt": "one\ntwo\nthree\n" })
  const answer = runTool("write_file", workspace, { file: "story.txt", content: "fresh\n" })
  assert.equal(answer.status, 0, answer.error)
  assert.equal(answer.out!["action"], "rewritten")
  assert.deepEqual(answer.out!["replaced"], { bytes: 14, lines: 3 })
  const fresh = runTool("write_file", workspace, { file: "new.txt", content: "born\n" })
  assert.equal(fresh.out!["action"], "created")
  assert.equal(fresh.out!["replaced"], undefined)
})
