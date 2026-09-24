import { spawnSync } from "node:child_process"
import { join } from "node:path"
import type { ProcessStatus } from "../../world/computer.ts"
import { LinuxProcesses } from "./linux-processes.ts"

export type ShellLaunch = Readonly<{ argv: readonly string[]; environment: Readonly<Record<string, string>> }>

/** The computer's facts, surveyed from the computer itself: one POSIX shell line run as a line of the machine runs,
 * with its user, environment and sandbox, whose `key<TAB>value` output becomes the words the exec tool states. A task
 * rediscovered this in every session, about forty generations over three days of tapes (dev 2026-09-20..23: `which
 * weasyprint chromium`, pip refused by PEP 668 then --break-system-packages and venvs, apt-get then sudo then whoami,
 * Cyrillic fonts hunted with fc-match and fontTools, Chromium found by `find` under /opt/playwright, ffmpeg and
 * whisper probed). The questions are fixed here; every answer is the computer's own. */
const PROGRAMS = "ffmpeg ffprobe tesseract pdftotext pdfinfo pdftoppm qpdf pandoc wkhtmltopdf xelatex pdflatex libreoffice soffice convert magick rsvg-convert inkscape git curl wget gcc make sqlite3 jq zip unzip"
const MODULES = "PIL numpy pandas matplotlib reportlab fpdf weasyprint xhtml2pdf fitz pypdf pdfminer fontTools docx openpyxl cv2 pytesseract faster_whisper whisper bs4 lxml requests"

const PYTHON = [
  "import importlib.util, os, sys, sysconfig",
  "print('python\\t' + sys.version.split()[0])",
  "print('managed\\t' + ('yes' if os.path.isfile(os.path.join(sysconfig.get_paths()['stdlib'], 'EXTERNALLY-MANAGED')) else 'no'))",
  "print('pip\\t' + ('yes' if importlib.util.find_spec('pip') else 'no'))",
  "print('venv\\t' + ('yes' if importlib.util.find_spec('venv') and importlib.util.find_spec('ensurepip') else 'no'))",
  "def found(name):",
  "    try: return importlib.util.find_spec(name) is not None",
  "    except Exception: return False",
  `for name in '${MODULES}'.split(): print(('module' if found(name) else 'nomodule') + '\\t' + name)`,
].join("\n")

/** Playwright is looked for where the machine's own browser server finds it, and asked where its Chromium stands. */
const NODE = [
  "const fs = require('node:fs'), path = require('node:path')",
  "console.log('node\\t' + process.version)",
  "const from = [process.env.BERRY_BROWSER_SERVER ? path.dirname(process.env.BERRY_BROWSER_SERVER) : process.cwd()]",
  "try {",
  "  const root = path.dirname(require.resolve('playwright/package.json', { paths: from }))",
  "  console.log('playwright\\t' + root)",
  "  const executable = require(root).chromium.executablePath()",
  "  if (fs.existsSync(executable)) console.log('chromium\\t' + executable)",
  "} catch {}",
].join("\n")

const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`

const SURVEY_LINE = [
  "exec </dev/null",
  "say() { printf '%s\\t%s\\n' \"$1\" \"$2\"; }",
  "say user \"$(id -un 2>/dev/null || echo unnamed) $(id -u)\"",
  "if [ \"$(id -u)\" = 0 ]; then say sudo root; elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then say sudo yes; else say sudo no; fi",
  "if [ -w /usr ]; then say system writable; else say system readonly; fi",
  `for name in ${PROGRAMS}; do if command -v "$name" >/dev/null 2>&1; then say program "$name"; else say missing "$name"; fi; done`,
  `if command -v python3 >/dev/null 2>&1; then python3 -c ${quoted(PYTHON)}; fi`,
  "node=\"${BERRY_NODE:-$(command -v node)}\"",
  `if [ -n "$node" ]; then ELECTRON_RUN_AS_NODE=1 "$node" -e ${quoted(NODE)} 2>/dev/null; fi`,
  "for name in chromium chromium-browser google-chrome google-chrome-stable; do if command -v \"$name\" >/dev/null 2>&1; then say chromium \"$(command -v \"$name\")\"; fi; done",
  "if command -v fc-list >/dev/null 2>&1; then say fonts \"$(fc-list : family 2>/dev/null | cut -d, -f1 | sort -u | wc -l)\"; say cyrillic \"$(fc-list :lang=ru family 2>/dev/null | cut -d, -f1 | sort -u | head -12 | paste -sd, -)\"; fi",
  "df -Pk . 2>/dev/null | awk 'NR==2 { print \"space\\tthe workspace \" $2 }'",
  "df -Pk \"${TMPDIR:-/tmp}\" 2>/dev/null | awk -v at=\"${TMPDIR:-/tmp}\" 'NR==2 { print \"space\\t\" at \" \" $2 }'",
].join("\n")

const sized = (kilobytes: number): string => kilobytes >= 1024 * 1024 ? `${Math.round(kilobytes / 1024 / 1024)} GiB` : `${Math.round(kilobytes / 1024)} MiB`
const listed = (names: readonly string[]): string => names.join(", ")

/** The survey's lines in words: facts and the road each fact implies, never a verdict. `stopped` names why the survey
 * ended early, when it did. */
export const surveyWords = (output: string, stopped?: string): string => {
  const values = new Map<string, string[]>()
  for (const line of output.split("\n")) {
    const tab = line.indexOf("\t")
    if (tab <= 0) continue
    const key = line.slice(0, tab)
    const value = line.slice(tab + 1).trim()
    if (value !== "") values.set(key, [...values.get(key) ?? [], value])
  }
  const one = (key: string): string | undefined => values.get(key)?.[0]
  const all = (key: string): readonly string[] => values.get(key) ?? []
  const words: string[] = []
  const [name, uid] = (one("user") ?? "").split(" ")
  const root = one("sudo") === "root"
  if (name !== undefined && name !== "") {
    const system = one("system") === "writable" ? "" : ", and /usr is read-only"
    words.push(`Lines run as ${name} (uid ${uid ?? "?"})${root ? `, root${system}` : one("sudo") === "yes" ? `, with sudo without a password${system}` : `, not root and without sudo${system}: apt-get and installs into the system are refused`}.`)
  }
  const python = one("python")
  if (python !== undefined) {
    const pip = one("pip") === "yes"
    const venv = one("venv") === "yes"
    const installs = one("managed") === "yes"
      ? `pip refuses installs outside a virtual environment (externally managed, PEP 668), --user included; ${venv ? "python3 -m venv DIR makes one, and DIR/bin/pip install NAME installs into it" : "python3 -m venv is unavailable"}`
      : pip ? `pip install NAME installs ${root || one("system") === "writable" ? "into the system" : "for this user"}${venv ? "; python3 -m venv DIR makes a separate environment" : ""}`
      : venv ? "pip is absent; python3 -m venv DIR makes an environment with its own pip" : "pip and venv are absent"
    const present = all("module")
    const absent = all("nomodule")
    words.push(`python3 ${python}: ${installs}.${present.length === 0 ? "" : ` Importable: ${listed(present)}.`}${absent.length === 0 ? "" : ` Not importable: ${listed(absent)}.`}`)
  }
  const node = one("node")
  const playwright = one("playwright")
  const chromium = [...new Set(all("chromium"))]
  if (node !== undefined) words.push(`node ${node}${playwright === undefined ? "" : `; Playwright's module stands at ${playwright} (require that path)`}.`)
  words.push(chromium.length === 0 ? "No Chromium was found on PATH or through Playwright." : `Chromium: ${listed(chromium)}.`)
  const fonts = one("fonts")
  if (fonts !== undefined) {
    const cyrillic = one("cyrillic")
    words.push(`Fonts: ${fonts} families; covering Cyrillic: ${cyrillic === undefined ? "none" : cyrillic.replaceAll(",", ", ")}.`)
  }
  const present = all("program")
  const missing = all("missing")
  if (present.length + missing.length > 0) words.push(`${present.length === 0 ? "" : `Programs present: ${listed(present)}. `}${missing.length === 0 ? "" : `Absent: ${listed(missing)}.`}`.trim())
  const space = all("space").flatMap(entry => {
    const cut = entry.lastIndexOf(" ")
    const kilobytes = Number(entry.slice(cut + 1))
    return cut > 0 && Number.isFinite(kilobytes) ? [`${entry.slice(0, cut)} is ${sized(kilobytes)}`] : []
  })
  if (space.length > 0) words.push(`Disk: ${listed(space)}.`)
  return `This computer, as surveyed when this machine was born: ${words.join(" ")}${stopped === undefined ? "" : ` The survey stopped early (${stopped}); what it did not reach was not surveyed.`}`
}

/** OS operations, never process ownership, journals, graph state or tool policy. */
export interface HostPlatform {
  readonly description: string
  /** The line in this platform's shell that surveys what the computer hosts; absent where none is written. */
  readonly survey?: string
  readonly detached: boolean
  shell(command: string): ShellLaunch
  snapshot(): ReadonlyMap<number, number>
  survivors(group: number, except: number): readonly string[]
  left(before: ReadonlyMap<number, number>, group: number, mark: string): readonly string[]
  status(group: number): ProcessStatus | undefined
  signal(group: number, signal: NodeJS.Signals): void
  owned?(computer: string, marks: ReadonlySet<string>): readonly number[]
}

export class PosixPlatform implements HostPlatform {
  owned(computer: string, marks: ReadonlySet<string>): readonly number[] {
    const result = spawnSync("/bin/ps", ["e", "-axo", "pid=,command="], { encoding: "utf8", timeout: 1000, maxBuffer: 4 * 1024 * 1024 })
    if (result.status !== 0) throw new Error("cannot inspect remaining machine processes")
    return result.stdout.split("\n").filter(line => /(?:^|\s)BERRY_COMPUTER=([^\s]+)/.exec(line)?.[1] === computer && marks.has(/(?:^|\s)BERRY_REQUEST=([^\s]+)/.exec(line)?.[1] ?? "")).flatMap(line => {
      const pid = /^\s*(\d+)\s/.exec(line)?.[1]
      return pid === undefined ? [] : [Number(pid)]
    })
  }
  readonly detached = true
  readonly description: string = "Bash with pipefail on POSIX. Use $NAME for environment variables and Bash syntax."
  readonly survey: string = SURVEY_LINE
  shell(command: string): ShellLaunch {
    return { argv: ["/bin/bash", "-lc", 'set -o "$BERRY_SHELLOPT"; eval "$BERRY_LINE"'], environment: { BERRY_LINE: command, BERRY_SHELLOPT: "pipefail" } }
  }
  snapshot(): ReadonlyMap<number, number> { return new Map() }
  survivors(group: number, except: number): readonly string[] {
    const result = spawnSync("/bin/ps", ["-axo", "pid=,pgid=,stat=,comm="], { encoding: "utf8", timeout: 1000, maxBuffer: 1024 * 1024 })
    if (result.status !== 0) return []
    return result.stdout.split("\n").flatMap(line => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line)
      return match && !/^[ZX]/.test(match[3]!) && Number(match[2]) === group && Number(match[1]) !== except ? [`${match[1]} ${match[4]}`] : []
    })
  }
  left(_before: ReadonlyMap<number, number>, group: number, _mark: string): readonly string[] { return this.survivors(group, group) }
  status(_group: number): ProcessStatus | undefined { return undefined }
  signal(group: number, signal: NodeJS.Signals): void {
    try { process.kill(-group, signal) } catch { try { process.kill(group, signal) } catch { /* already gone */ } }
  }
}

export class LinuxPlatform extends PosixPlatform {
  readonly #processes = new LinuxProcesses()
  override owned(computer: string, marks: ReadonlySet<string>): readonly number[] { return this.#processes.owned(computer, marks) }
  override snapshot(): ReadonlyMap<number, number> { return this.#processes.snapshot() }
  override survivors(group: number, except: number): readonly string[] { return this.#processes.survivors(group, except) }
  override left(before: ReadonlyMap<number, number>, group: number, mark: string): readonly string[] { return this.#processes.left(before, group, mark) }
  override status(group: number): ProcessStatus | undefined { return this.#processes.status(group) }
}

export class WindowsPlatform implements HostPlatform {
  readonly detached = false
  readonly description = "Windows PowerShell 5.1, without profiles. Use $env:NAME and PowerShell syntax; Bash syntax, heredocs and && are unavailable: 2>nul opens a device, redirect to $null; there is no tail, head or grep, use Select-Object -First/-Last N and Select-String. Get-Content and Out-File read and write ANSI unless told -Encoding UTF8: pass it to both, or non-ASCII text arrives doubly encoded. Invoke a quoted executable with &: & $env:BERRY_NODE script.js. Output is UTF-8. Check native exit codes with $LASTEXITCODE; only the last native exit code is returned. Stop terminates the current process tree forcibly; detached descendants are not a sandbox."
  readonly #system: string
  constructor(systemRoot: string) {
    if (!systemRoot) throw new Error("Windows SystemRoot is required")
    this.#system = join(systemRoot, "System32")
  }
  shell(command: string): ShellLaunch {
    const script = '$ErrorActionPreference="Stop"; $ProgressPreference="SilentlyContinue"; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); $OutputEncoding=[Console]::OutputEncoding; $LASTEXITCODE=0; try { . ([scriptblock]::Create($env:BERRY_LINE)); $succeeded=$?; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; if (-not $succeeded) { exit 1 }; exit 0 } catch { [Console]::Error.WriteLine($_.ToString()); exit 1 }'
    // Without PATHEXT Windows PowerShell treats even an absolute .exe path as
    // a document: it opens it asynchronously and falsely reports an empty success.
    return { argv: [join(this.#system, "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], environment: { BERRY_LINE: command, PATHEXT: ".COM;.EXE;.BAT;.CMD", ComSpec: join(this.#system, "cmd.exe") } }
  }
  snapshot(): ReadonlyMap<number, number> { return new Map() }
  survivors(_group: number, _except: number): readonly string[] { return [] }
  left(_before: ReadonlyMap<number, number>, _group: number, _mark: string): readonly string[] { return [] }
  status(_group: number): ProcessStatus | undefined { return undefined }
  signal(group: number, _signal: NodeJS.Signals): void {
    // Windows has no POSIX group signals. Keep the tree root alive until the
    // OS has enumerated its descendants; killing only the shell first loses them.
    const result = spawnSync(join(this.#system, "taskkill.exe"), ["/PID", String(group), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 5000 })
    if (result.error) throw result.error
  }
}

export function hostPlatform(platform: NodeJS.Platform, environment: Readonly<Record<string, string | undefined>>): HostPlatform {
  if (platform === "linux") return new LinuxPlatform()
  if (platform === "darwin") return new PosixPlatform()
  if (platform === "win32") return new WindowsPlatform(environment["SystemRoot"] ?? environment["SYSTEMROOT"] ?? "")
  throw new Error(`Unsupported host platform: ${platform}`)
}
