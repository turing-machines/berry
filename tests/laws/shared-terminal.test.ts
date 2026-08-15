// The shared terminal (§12 embed road, tmux sharing canon): one PTY,
// two operators — the human over the program's own xterm viewer
// (WebSocket, ttyd wire), the model over its stdin with a CLEANED
// record projection: ANSI stripped, lines coalesced, the alternate
// screen suppressed to a stated fact. Witnessed against a real shell
// on a real PTY (python3 bridge; `script` fallback tolerated).
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const seed = new URL("../../seed/tools/", import.meta.url).pathname

type Term = Readonly<{
  child: ChildProcess
  ready: Readonly<{ event: string; scope: string; resize: boolean }>
  view: Readonly<{ url: string; title: string; raise: boolean }>
  clean: () => string
  stderr: () => string
}>

const startTerminal = (dir: string, shell = "bash"): Promise<Term> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(seed, "shared_terminal", "main"), "--shell", shell, "--title", "Test terminal"], {
      cwd: dir,
      stdio: ["pipe", "pipe", "pipe"],
    })
    let stdout = ""
    let cleanText = ""
    let stderr = ""
    let ready: Term["ready"] | undefined
    let view: Term["view"] | undefined
    const timer = setTimeout(() => {
      child.kill("SIGTERM")
      reject(new Error(`terminal never became ready: ${stderr}`))
    }, 15000)
    child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8")
      let newline
      while ((newline = stdout.indexOf("\n")) >= 0) {
        const line = stdout.slice(0, newline)
        stdout = stdout.slice(newline + 1)
        if (ready === undefined || view === undefined) {
          let parsed
          try {
            parsed = JSON.parse(line)
          } catch {
            continue
          }
          if (parsed?.event === "ready") ready = parsed
          else if (parsed?.view !== undefined && parsed.view !== null) view = parsed.view
          if (ready !== undefined && view !== undefined) {
            clearTimeout(timer)
            resolve({ child, ready, view, clean: () => cleanText, stderr: () => stderr })
          }
        } else {
          // Past the two declarations, stdout IS the model's cleaned
          // projection of the terminal.
          cleanText += `${line}\n`
        }
      }
    })
    child.once("error", reject)
    child.once("exit", (code) => {
      if (ready === undefined) {
        clearTimeout(timer)
        reject(new Error(`terminal exited ${code}: ${stderr}`))
      }
    })
  })

const stop = (child: ChildProcess): Promise<void> =>
  new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve()
    child.once("exit", () => resolve())
    child.kill("SIGTERM")
  })

type Viewer = Readonly<{ ws: WebSocket; raw: () => string; texts: () => readonly string[]; closed: Promise<void> }>

const connectViewer = (viewUrl: string): Promise<Viewer> =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`${viewUrl.replace("http://", "ws://")}ws`)
    ws.binaryType = "arraybuffer"
    let raw = ""
    const texts: string[] = []
    const closed = new Promise<void>((resolveClose) => ws.addEventListener("close", () => resolveClose()))
    ws.addEventListener("message", (event) => {
      if (typeof event.data === "string") {
        texts.push(event.data)
        return
      }
      const bytes = new Uint8Array(event.data as ArrayBuffer)
      if (bytes[0] === 0x30) raw += Buffer.from(bytes.subarray(1)).toString("utf8")
    })
    ws.addEventListener("open", () => resolve({ ws, raw: () => raw, texts: () => texts, closed }))
    ws.addEventListener("error", () => reject(new Error("viewer connect failed")))
  })

const until = async (condition: () => boolean, ms = 8000): Promise<void> => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (condition()) return
    await new Promise((tick) => setTimeout(tick, 50))
  }
  assert.fail("condition never held")
}

test("one PTY, two operators: the viewer types off the record, the model types through its recorded stdin and reads clean lines", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-terminal-"))
  let term: Term | undefined
  try {
    term = await startTerminal(dir)
    assert.equal(term.ready.scope, "terminal")
    assert.match(term.view.url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/$/)
    assert.equal(term.view.title, "Test terminal")

    const viewer = await connectViewer(term.view.url)
    await until(() => viewer.raw().length > 0) // the prompt reached the human

    // The human's keystrokes cross the view straight into the PTY.
    viewer.ws.send("0echo human-road-7\n")
    await until(() => viewer.raw().includes("human-road-7"))

    // The model's keystrokes cross its stdin; the echo and the output
    // come back CLEAN on stdout — and the viewer sees the same bytes
    // raw, plus the agent-typing badge as chrome, never in-band.
    term.child.stdin?.write("echo model-road-42\n")
    await until(() => term!.clean().includes("model-road-42"))
    await until(() => viewer.raw().includes("model-road-42"))
    assert.ok(viewer.texts().includes("a1"), "the viewer is told the agent is typing")

    // ANSI is stripped from the record projection, never from the view.
    term.child.stdin?.write("printf '\\033[31mpaint-me\\033[0m\\n'\n")
    await until(() => term!.clean().includes("paint-me"))
    assert.ok(!term.clean().includes("["), "no escape soup reaches the record road")

    viewer.ws.close()
    await viewer.closed
  } finally {
    if (term !== undefined) await stop(term.child)
    await rm(dir, { recursive: true, force: true })
  }
})

test("geometry is the viewer's: a resize reaches the shell (python road)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-terminal-"))
  let term: Term | undefined
  try {
    term = await startTerminal(dir)
    if (!term.ready.resize) return // `script` fallback: stated, not silent
    const viewer = await connectViewer(term.view.url)
    await until(() => viewer.raw().length > 0)
    viewer.ws.send(`1${JSON.stringify({ columns: 100, rows: 30 })}`)
    await new Promise((tick) => setTimeout(tick, 300))
    viewer.ws.send("0stty size\n")
    await until(() => viewer.raw().includes("30 100"))
    viewer.ws.close()
  } finally {
    if (term !== undefined) await stop(term.child)
    await rm(dir, { recursive: true, force: true })
  }
})

test("the alternate screen is a stated fact on the record road, not a stream; a late viewer gets the replay", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-terminal-"))
  let term: Term | undefined
  try {
    term = await startTerminal(dir)
    const viewer = await connectViewer(term.view.url)
    await until(() => viewer.raw().length > 0)
    // Enter the alternate screen, print, leave — vim/top in miniature.
    term.child.stdin?.write("printf '\\033[?1049h'; echo SECRET-$((6 * 7))-FS; printf '\\033[?1049l'; echo back-again\n")
    await until(() => term!.clean().includes("interactive application closed"))
    assert.ok(term.clean().includes("interactive full-screen application on screen"), "entering the alternate screen is stated")
    assert.ok(!term.clean().includes("SECRET-42-FS"), "full-screen output never streams to the record road")
    await until(() => term!.clean().includes("back-again"))
    // The view saw it all raw — and a LATE viewer replays recent bytes.
    assert.ok(viewer.raw().includes("SECRET-42-FS"))
    const late = await connectViewer(term.view.url)
    await until(() => late.raw().includes("SECRET-42-FS"))
    viewer.ws.close()
    late.ws.close()
  } finally {
    if (term !== undefined) await stop(term.child)
    await rm(dir, { recursive: true, force: true })
  }
})

test("an escape sequence split across reads never leaks into the record; backspace and carriage-return are resolved", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-terminal-"))
  let term: Term | undefined
  try {
    term = await startTerminal(dir)
    // An OSC title longer than any fixed holdback, its terminator
    // arriving in a LATER read — the class that once leaked the
    // prompt text into the record twice. Every marker is COMPUTED:
    // the command's echo must not be able to satisfy a wait or smuggle
    // a leak marker in (an echo-satisfied wait once let the witness
    // pass before the output it judged had even arrived).
    term.child.stdin?.write("printf '\\033]0;LK-%s-0123456789-ABCDEFGHIJKLMNOP' $((6 * 7)); sleep 0.4; printf '\\007'; echo osc-done-$((6 * 7))\n")
    await until(() => term!.clean().includes("osc-done-42"))
    // "K-42", not "LK-42": the false-CSI-match leak eats the first
    // letter — the weaker assertion once let the bug pass green.
    assert.ok(!term.clean().includes("K-42"), "a split escape sequence is held whole, never fed to the strip in halves")
    assert.ok(!/[\x00-\x08\x0b-\x1f\x7f]/.test(term.clean()), "no control char reaches the record road")

    // \b steps the cursor back and the next write overwrites — the
    // record reads "ac", never cursor art ("lpackage.json" on a tape).
    term.child.stdin?.write("printf 'ab\\bc\\n'\n")
    await until(() => /^ac$/m.test(term!.clean()))

    // \r returns to column 0 — a rewritten line keeps its LAST write,
    // rewrites are not concatenated.
    term.child.stdin?.write("printf 'AAAA-1111\\rBBBB-2222\\rCCCC-%s\\n' $((6 * 7))\n")
    await until(() => term!.clean().includes("CCCC-42"))
    assert.ok(!term.clean().includes("AAAA-1111BBBB"), "carriage-return rewrites resolve to the final line")
  } finally {
    if (term !== undefined) await stop(term.child)
    await rm(dir, { recursive: true, force: true })
  }
})

test("human-driven output batches and compresses instead of summoning the model per line", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-terminal-"))
  let term: Term | undefined
  try {
    term = await startTerminal(dir)
    const viewer = await connectViewer(term.view.url)
    await until(() => viewer.raw().length > 0)
    // The human runs a chatty command; the model never typed, so the
    // record road batches on the quiet gap and compresses the burst
    // to head + count + tail (a live ping once woke the model every
    // second for a narration nobody asked for).
    viewer.ws.send("0for i in $(seq 1 60); do echo drip-line-$i; done\n")
    await until(() => term!.clean().includes("drip-line-60"))
    assert.ok(term.clean().includes("lines omitted — the view shows everything live"), "the burst is compressed with a stated count")
    assert.ok(!term.clean().includes("drip-line-30"), "the middle of the burst does not reach the record")
    // The model's own road stays fast and whole.
    term.child.stdin?.write("echo after-burst-$((7 * 6))\n")
    await until(() => term!.clean().includes("after-burst-42"))
    viewer.ws.close()
  } finally {
    if (term !== undefined) await stop(term.child)
    await rm(dir, { recursive: true, force: true })
  }
})

test("the declaration is its own home: the terminal's contract lives in its schema", async () => {
  const { readFile } = await import("node:fs/promises")
  const schema = JSON.parse(await readFile(join(seed, "shared_terminal", "schema.json"), "utf8"))
  assert.match(schema.description, /sys_spawn/)
  assert.match(schema.description, /sys_stdin/)
  assert.match(schema.description, /alternate screen/)
  assert.match(schema.description, /tmux/)
  assert.match(schema.description, /surface\/<name>/)
  // A live tape burned a pass on a newline-less write: the contract
  // must teach that a command executes only when its newline arrives.
  assert.match(schema.description, /pass line true/)
  assert.match(schema.description, /batched/)
  // The mc tape: the contract must teach the snapshot's highlight
  // marks, the stated cursor, and that an unchanged screen means the
  // keys ARRIVED — the misdiagnosis was "my arrows go through as
  // literal text" while every key had decoded and landed.
  assert.match(schema.description, /⟦/)
  assert.match(schema.description, /cursor row/)
  assert.match(schema.description, /screen unchanged/)
})

test("KEY NOTATION on the model road: <Esc>/<CR>/<C-x> decode to the bytes a model cannot emit, unknown <...> and shell redirects stay the text they are, and the full-screen delivery is STATED", async () => {
  // The witnessed class: a live model drove nvim, tried three times to
  // leave insert mode, physically failed to produce \x1b, and mangled
  // the user's buffer with bare newlines before surrendering — vim
  // notation is the model's prior; the terminal's own seam absorbs it.
  const dir = await mkdtemp(join(tmpdir(), "berry-term-keys-"))
  let term: Awaited<ReturnType<typeof startTerminal>> | undefined
  try {
    term = await startTerminal(dir)
    const viewer = await connectViewer(term.view.url)
    // Ordinary shell text with redirect-shaped '<' survives verbatim.
    term.child.stdin?.write("printf 'x' > marker.txt; wc -c < marker.txt\n")
    await until(() => /^1$/m.test(term!.clean()))
    // Unknown <...> is text: the file lands with the literal tag.
    term.child.stdin?.write("echo '<html>-ok'\n")
    await until(() => term!.clean().includes("<html>-ok"))
    // The keys: <C-v> is decodable too, but the witness is Esc — enter
    // cat, type, then <C-c> ends it; every byte here is notation.
    term.child.stdin?.write("cat > typed.txt<CR>")
    await new Promise((tick) => setTimeout(tick, 300))
    term.child.stdin?.write("hello-keys<CR><C-d>")
    await until(() => term!.clean().includes("$"))
    term.child.stdin?.write("cat typed.txt<CR>")
    await until(() => /^hello-keys$/m.test(term!.clean()))
    // The byte itself, proven: read one raw key, print its code — 27
    // is the escape a model cannot emit any other way. (The statement
    // above renders \x1b back as "<Esc>", so only this functional
    // probe distinguishes a decoded key from the literal text.)
    term.child.stdin?.write("read -rsn1 k; printf 'code-%d\\n' \"'$k\"<CR>")
    await new Promise((tick) => setTimeout(tick, 300))
    term.child.stdin?.write("<Esc>")
    await until(() => /^code-27$/m.test(term!.clean()))
    // The full-screen statement: enter the alternate screen, send keys
    // — the projection STATES the delivery instead of leaving the
    // model blind (the "did my Esc arrive?" class).
    term.child.stdin?.write("printf '\\033[?1049h'; sleep 2; printf '\\033[?1049l'; echo left-alt\n")
    await until(() => term!.clean().includes("full-screen application"))
    term.child.stdin?.write("i-text<Esc>")
    await until(() => term!.clean().includes("[agent keys → full-screen app: i-text<Esc>]"))
    await until(() => term!.clean().includes("left-alt"))
    viewer.ws.close()
  } finally {
    if (term !== undefined) await stop(term.child)
    await rm(dir, { recursive: true, force: true })
  }
})

test("THE SCREEN EYE: entering the alternate screen states a settled snapshot, keys refresh it — the model reads what is drawn, status line included", async () => {
  // The witnessed class: a live model twice typed ex-commands into
  // vim's INSERT mode because it could not see "-- INSERT --" — keys
  // decoded fine (the same tape proves it), the missing half was the
  // eye. The engine is the viewer's own emulator, headless.
  const dir = await mkdtemp(join(tmpdir(), "berry-term-grid-"))
  let term: Awaited<ReturnType<typeof startTerminal>> | undefined
  try {
    term = await startTerminal(dir)
    const shots = () => term!.clean().split("[screen]").length - 1
    term.child.stdin?.write("printf '\\033[?1049h\\033[2;3HHELLO-GRID\\033[10;1H-- INSERT --'; sleep 4; printf '\\033[?1049l'; echo grid-done\n")
    await until(() => term!.clean().includes("full-screen application"))
    // The FIRST look — before any key was ever sent: the app took the
    // screen, the settled snapshot states what it drew.
    await until(() => shots() >= 1)
    const first = term!.clean()
    assert.ok(first.includes("HELLO-GRID"), "the drawn content is readable")
    assert.ok(first.includes("-- INSERT --"), "the status line — the exact fact the blind model lacked — is readable")
    // Keys refresh the look after the app settles. (This app is a bare
    // `sleep` behind an echoing tty: the driver draws the key back as
    // ^[ — the repaint genuinely differs, so a full frame rides. The
    // identical-repaint law is witnessed where echo is off: the
    // selection-bar test below.)
    term.child.stdin?.write("<Esc>")
    await until(() => shots() >= 2)
    await until(() => term!.clean().includes("grid-done"))
  } finally {
    if (term !== undefined) await stop(term.child)
    await rm(dir, { recursive: true, force: true })
  }
})

test("F-KEYS and DECCKM: <F3> is a function key not two letters, and arrows follow the app's own cursor-key mode — the mc class", async () => {
  // The witnessed class: a live model spelled a bare "F3" (typed two
  // letters into mc) and its CSI arrows never moved an S-Lang cursor
  // that had asked for application mode — ESC[ A read as ESC + menu.
  const dir = await mkdtemp(join(tmpdir(), "berry-term-fkeys-"))
  let term: Awaited<ReturnType<typeof startTerminal>> | undefined
  const codes = "read -rsn3 k; printf '%s' \"$k\" | od -An -tu1 | tr -s ' ' '-'"
  try {
    term = await startTerminal(dir)
    // <F3> delivers \x1bOR — the three bytes, proven by their codes.
    term.child.stdin?.write(`f3() { ${codes}; }; f3<CR>`)
    await new Promise((tick) => setTimeout(tick, 400))
    term.child.stdin?.write("<F3>")
    await until(() => term!.clean().includes("-27-79-82"))
    // Normal mode: <Up> is CSI \x1b[A...
    term.child.stdin?.write(`up() { ${codes}; }; up<CR>`)
    await new Promise((tick) => setTimeout(tick, 400))
    term.child.stdin?.write("<Up>")
    await until(() => term!.clean().includes("-27-91-65"))
    // ...the app sets DECCKM — the same <Up> now delivers the
    // application dialect \x1bOA, exactly as a real keyboard would.
    term.child.stdin?.write(`app() { printf '\\033[?1h'; ${codes}; printf '\\033[?1l'; }; app<CR>`)
    await new Promise((tick) => setTimeout(tick, 500))
    term.child.stdin?.write("<Up>")
    await until(() => term!.clean().includes("-27-79-65"))
  } finally {
    if (term !== undefined) await stop(term.child)
    await rm(dir, { recursive: true, force: true })
  }
})

test("ALT-SCREEN FLICKER: leave-then-reenter within a breath states nothing — a startup dance is not a close (a model once reported a running app dead)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-term-flicker-"))
  let term: Awaited<ReturnType<typeof startTerminal>> | undefined
  try {
    term = await startTerminal(dir)
    // The mc dance: enter, leave, re-enter within the window, run,
    // then a real leave.
    term.child.stdin?.write("printf '\\033[?1049h'; printf '\\033[?1049l'; printf '\\033[?1049h'; sleep 2; printf '\\033[?1049l'; echo dance-done\n")
    await until(() => term!.clean().includes("dance-done"))
    // The close NOTE debounces past the leave itself — wait it out.
    const closes = () => term!.clean().split("[interactive application closed]").length - 1
    await until(() => closes() >= 1)
    const enters = term!.clean().split("[interactive full-screen application").length - 1
    assert.equal(enters, 1, "the flicker re-enter states no second opening")
    assert.equal(closes(), 1, "only the REAL leave states a close — the mid-dance one dissolved")
  } finally {
    if (term !== undefined) await stop(term.child)
    await rm(dir, { recursive: true, force: true })
  }
})

test("--shell honors its own contract: a COMMAND LINE runs on the PTY — the ssh/docker-exec class, not only a bare binary", async () => {
  // The witnessed gap: the schema promised --shell <command>, the
  // python road execvp'd the whole line as one binary name — an
  // interactive `ssh user@host` session would have died ENOENT at
  // launch while `vim` happened to work.
  const dir = await mkdtemp(join(tmpdir(), "berry-term-shellcmd-"))
  let term: Awaited<ReturnType<typeof startTerminal>> | undefined
  try {
    term = await startTerminal(dir, "echo multiword-ok && exec bash")
    await until(() => /^multiword-ok$/m.test(term!.clean()))
    // The session behind the command line is live and interactive.
    term.child.stdin?.write("echo still-alive\n")
    await until(() => /^still-alive$/m.test(term!.clean()))
  } finally {
    if (term !== undefined) await stop(term.child)
    await rm(dir, { recursive: true, force: true })
  }
})

test("THE EYE READS ATTRIBUTES: a highlighted run wears ⟦…⟧, dominant-ground text does not, and the cursor is stated until the app hides it", async () => {
  // The witnessed class (mc tape): a TUI's state can be drawn as an
  // ATTRIBUTE — mc's selection bar is a background, vim's -- INSERT --
  // was characters. The character-only eye killed the class's first
  // instance and left the second alive: a model navigated mc blind,
  // killed two healthy terminals and declared its working arrows
  // broken. The eye must state characters AND ground.
  const dir = await mkdtemp(join(tmpdir(), "berry-term-attrs-"))
  let term: Awaited<ReturnType<typeof startTerminal>> | undefined
  try {
    term = await startTerminal(dir)
    const shots = () => term!.clean().split("[screen]").length - 1
    term.child.stdin?.write(
      "printf '\\033[?1049h\\033[2;1Hplain-text-row\\033[4;1H\\033[7mselected-bar\\033[0m after\\033[6;1H\\033[44mpainted-run\\033[0m\\033[8;3H'; sleep 4; printf '\\033[?25l\\033[9;1Hlate-draw'; sleep 3; printf '\\033[?1049l'; echo attrs-done\n",
    )
    await until(() => shots() >= 1)
    const first = term!.clean().split("[screen]")[1]!.split("[/screen]")[0]!
    assert.ok(first.includes("⟦selected-bar⟧ after"), "an inverse run wears the marks and they close at its boundary")
    assert.ok(first.includes("⟦painted-run⟧"), "a colored-background run wears the marks")
    assert.ok(first.includes("plain-text-row") && !first.includes("⟦plain-text-row"), "dominant-ground text rides unmarked")
    assert.ok(first.includes("[cursor row 8 col 3]"), "the visible cursor is stated, 1-based, where the app left it")
    // The app hides the cursor (DECTCEM) and draws more; a key earns
    // the next settled look.
    await new Promise((tick) => setTimeout(tick, 4500))
    term.child.stdin?.write("<Right>")
    await until(() => shots() >= 2 && term!.clean().includes("late-draw"))
    const last = term!.clean().split("[screen]").at(-1)!.split("[/screen]")[0]!
    assert.ok(last.includes("late-draw"), "the fresh drawing reads in the new frame")
    assert.ok(!last.includes("[cursor"), "a DECTCEM-hidden cursor is not stated — the eye never invents a fact")
    await until(() => term!.clean().includes("attrs-done"))
  } finally {
    if (term !== undefined) await stop(term.child)
    await rm(dir, { recursive: true, force: true })
  }
})

test("THE SELECTION BAR IS VISIBLE AND MOVES; a key with no visible effect states [screen unchanged] — the mc navigation class, dead", async () => {
  // The live tape replayed: mc-shaped list, reverse-video bar, arrows
  // move it. The model of the tape pressed <Down>, saw a byte-identical
  // frame, and concluded its keys arrive as literal text. Now the bar
  // is IN the frame, its move is a new frame, and a no-effect key is
  // the stated fact [screen unchanged] — never a suspicious duplicate.
  const dir = await mkdtemp(join(tmpdir(), "berry-term-bar-"))
  let term: Awaited<ReturnType<typeof startTerminal>> | undefined
  const tui = [
    "sel=1",
    "draw() {",
    "  printf '\\033[2J\\033[H'",
    "  i=0",
    "  for it in .. .run package.json; do",
    "    i=$((i+1))",
    "    if [ \"$i\" -eq \"$sel\" ]; then printf '\\033[7m%s\\033[0m\\n' \"$it\"; else printf '%s\\n' \"$it\"; fi",
    "  done",
    "}",
    "printf '\\033[?1049h'",
    "draw",
    "while IFS= read -rsn1 k; do",
    "  case \"$k\" in",
    "    $'\\x1b') IFS= read -rsn2 r",
    "      case \"$r\" in",
    "        '[B') if [ \"$sel\" -lt 3 ]; then sel=$((sel+1)); fi; draw;;",
    "        '[A') if [ \"$sel\" -gt 1 ]; then sel=$((sel-1)); fi; draw;;",
    "      esac;;",
    "    q) break;;",
    "  esac",
    "done",
    "printf '\\033[?1049l'",
    "echo tui-done",
    "",
  ].join("\n")
  try {
    await writeFile(join(dir, "tui.sh"), tui)
    term = await startTerminal(dir, "bash tui.sh")
    const shots = () => term!.clean().split("[screen]").length - 1
    const frame = (n: number) => term!.clean().split("[screen]")[n]!.split("[/screen]")[0]!
    await until(() => shots() >= 1)
    assert.ok(term.clean().includes("keys act as they arrive"), "the entry note teaches the full-screen input law at the point of use")
    assert.ok(frame(1).includes("⟦..⟧"), "the bar stands visible on the first entry")
    assert.ok(frame(1).includes("\n.run") && !frame(1).includes("⟦.run⟧"), "unselected rows ride unmarked")
    // A key the app ignores: delivered, nothing visibly new — stated.
    term.child.stdin?.write("x")
    await until(() => term!.clean().includes("[screen unchanged]"))
    assert.equal(shots(), 1, "no duplicate frame rides for a no-effect key")
    // The arrow moves the bar — and the move IS a new frame.
    term.child.stdin?.write("<Down>")
    await until(() => shots() >= 2 && frame(shots()).includes("⟦.run⟧"))
    assert.ok(!frame(shots()).includes("⟦..⟧"), "the bar left the first row")
    term.child.stdin?.write("<Down>")
    await until(() => shots() >= 3 && frame(shots()).includes("⟦package.json⟧"))
    // The exact act the tape's model was one key away from: the bar
    // stands on package.json and the model can SEE it there.
  } finally {
    if (term !== undefined) await stop(term.child)
    await rm(dir, { recursive: true, force: true })
  }
})
