import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseJson } from "../utils/parse-json.cjs"
import { Journal, journalDirectory } from "./dev-log.ts"

/** One adb command: its output, or a throw when it failed or did not answer in time. */
export type AdbRun = (args: readonly string[], timeoutMs?: number) => Promise<string>

const wsl = process.platform === "linux" && (() => { try { return /microsoft/i.test(readFileSync("/proc/version", "utf8")) } catch { return false } })()

/** The adb that sees this computer's USB. Under WSL that is the Windows one, since the Linux side holds no USB;
 * BERRY_ADB names another. */
export function findAdb(): string | undefined {
  const sdk = process.env["ANDROID_HOME"] ?? process.env["ANDROID_SDK_ROOT"]
  const users = (): readonly string[] => { try { return readdirSync("/mnt/c/Users") } catch { return [] } }
  const candidates = [process.env["BERRY_ADB"],
    ...(wsl ? ["adb.exe", "/mnt/c/platform-tools/adb.exe", ...users().map(user => `/mnt/c/Users/${user}/AppData/Local/Android/Sdk/platform-tools/adb.exe`)]
      : ["adb", ...(sdk ? [join(sdk, "platform-tools", process.platform === "win32" ? "adb.exe" : "adb")] : [])])]
  return candidates.find((candidate): candidate is string => {
    if (!candidate || (candidate.includes("/") && !existsSync(candidate))) return false
    try { execFileSync(candidate, ["version"], { timeout: 10_000, stdio: "ignore" }); return true } catch { return false }
  })
}

export const adbRun = (adb: string): AdbRun => (args, timeoutMs = 10_000) => new Promise((resolve, reject) => {
  execFile(adb, [...args], { timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 1 << 20 }, (error, stdout) => error ? reject(error) : resolve(stdout))
})

/** A file's path as the adb reads it: the Windows adb under WSL takes a Windows path. */
export const adbPath = (adb: string, file: string): string => wsl && adb.endsWith(".exe") ? execFileSync("wslpath", ["-w", file], { encoding: "utf8" }).trim() : file

export type Phone = Readonly<{ serial: string; state: string; model: string }>
export const phones = (devices: string): readonly Phone[] => devices.split(/\r?\n/).slice(1).flatMap(line => {
  const [serial, state, ...rest] = line.trim().split(/\s+/)
  return serial && state ? [{ serial, state, model: rest.find(item => item.startsWith("model:"))?.slice("model:".length).replaceAll("_", " ") ?? serial }] : []
})

const OFFLINE_RESTART_MS = 30_000

/** The phone's roads to a Cloud on this computer: `adb reverse` lands each port on the phone's own loopback, where a
 * preview's connection settings look for the dev Cloud and a call finds its relay. A phone plugged in once is also
 * taken onto Wi-Fi: adb is opened on the phone's network port and connected there, so the same roads hold with the
 * cable out, as long as phone and computer share a network, and the address is remembered for the next start (a
 * restart of the phone closes the port, and one more plug opens it; BERRY_PHONE_WIFI=off keeps to the cable). The road lives in the adb transport and goes with it, on every
 * replug, every adb restart and whenever the phone drops to offline (2026-09-19: six transports in ten minutes, and
 * the app said it could not reach Berry). So it is held rather than set: each tick reads what adb holds and restores
 * what is missing, brings an offline phone back, restarts an adb that stopped answering, and says a thing once. */
export class PhoneLink {
  readonly #run: AdbRun
  readonly #ports: readonly number[]
  readonly #wifi: Readonly<{ remembered(): string | undefined; remember(address: string): void }> | undefined
  readonly #log: (line: string) => void
  readonly #now: () => number
  readonly #said = new Map<string, string>()
  readonly #offline = new Map<string, number>()
  #silent = 0
  #ticks = 0

  constructor(run: AdbRun, ports: number | readonly number[], log: (line: string) => void = line => console.log(line), now: () => number = Date.now,
    wifi?: Readonly<{ remembered(): string | undefined; remember(address: string): void }>) {
    this.#run = run; this.#ports = typeof ports === "number" ? [ports] : ports; this.#log = log; this.#now = now; this.#wifi = wifi
  }

  #say(serial: string, line: string): void {
    if (this.#said.get(serial) === line) return
    this.#said.set(serial, line)
    this.#log(`phone: ${line}`)
  }

  async #restart(why: string): Promise<void> {
    this.#log(`phone: ${why}; restarting adb`)
    await this.#run(["kill-server"]).catch(() => wsl ? this.#windowsKill() : undefined)
    this.#offline.clear()
  }
  #windowsKill(): Promise<void> {
    return new Promise(resolve => { execFile("taskkill.exe", ["/F", "/IM", "adb.exe"], { timeout: 10_000 }, () => resolve()) })
  }

  /** One pass over the phones adb holds; answers the ones that are ready. */
  async tick(): Promise<readonly Phone[]> {
    let listed: string
    // `devices` starts a server that is not running; one that does not answer twice over is restarted.
    try { listed = await this.#run(["devices", "-l"], 15_000); this.#silent = 0 }
    catch { if (++this.#silent >= 2) { this.#silent = 0; await this.#restart("adb did not answer") } return [] }
    const present = phones(listed)
    // The remembered Wi-Fi address is tried every few ticks while adb does not hold it: `connect` to a phone that is
    // away costs a short wait and changes nothing.
    const address = this.#wifi?.remembered()
    if (address !== undefined && this.#ticks++ % 5 === 0 && !present.some(phone => phone.serial === address)) await this.#run(["connect", address], 8000).catch(() => {})
    for (const serial of this.#said.keys()) if (!present.some(phone => phone.serial === serial)) {
      this.#log(`phone: ${serial} left`); this.#said.delete(serial); this.#offline.delete(serial)
    }
    for (const phone of present) await this.#hold(phone).catch(error => this.#say(phone.serial, `${phone.model} could not be reached: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`))
    return present.filter(phone => phone.state === "device")
  }

  async #hold({ serial, state, model }: Phone): Promise<void> {
    if (state === "unauthorized") { this.#say(serial, `${model} asks to allow USB debugging: confirm it on the phone`); return }
    if (state !== "device") {
      const since = this.#offline.get(serial) ?? this.#now()
      this.#offline.set(serial, since)
      this.#say(serial, `${model} is ${state}; reconnecting it`)
      if (this.#now() - since >= OFFLINE_RESTART_MS) await this.#restart(`${model} stayed ${state}`)
      else await this.#run(["reconnect", "offline"])
      return
    }
    this.#offline.delete(serial)
    const held = await this.#run(["-s", serial, "reverse", "--list"])
    // A road restored is said again: the same line over and over is a phone whose connection keeps dropping.
    for (const port of this.#ports) if (!held.includes(`tcp:${port} tcp:${port}`)) { await this.#run(["-s", serial, "reverse", `tcp:${port}`, `tcp:${port}`]); this.#said.delete(serial) }
    const cable = !serial.includes(":")
    this.#say(serial, `${model} reaches this computer's ${this.#ports.length > 1 ? "ports" : "port"} ${this.#ports.join(", ")} on its own 127.0.0.1, over ${cable ? "the cable" : "Wi-Fi"}`)
    if (cable && this.#wifi) await this.#ontoWifi(serial, model)
  }

  /** Opens adb on the plugged phone's network port once, and connects to it at its Wi-Fi address. */
  async #ontoWifi(serial: string, model: string): Promise<void> {
    // The Wi-Fi interface is wlan0 on most phones and wlan1 on a Pixel 9: whichever wlan holds an address.
    const ip = /\d+: wlan\d+:[^\n]*\n\s+inet (\d+\.\d+\.\d+\.\d+)\//.exec(await this.#run(["-s", serial, "shell", "ip", "-f", "inet", "addr"]).catch(() => ""))?.[1]
    if (ip === undefined) return
    const address = `${ip}:5555`
    if (this.#wifi!.remembered() === address && (await this.#run(["-s", serial, "shell", "getprop", "service.adb.tcp.port"])).trim() === "5555") return
    if ((await this.#run(["-s", serial, "shell", "getprop", "service.adb.tcp.port"])).trim() !== "5555") {
      this.#log(`phone: opening adb on ${model}'s network port, so it stays reachable over Wi-Fi with the cable out`)
      await this.#run(["-s", serial, "tcpip", "5555"])
    }
    this.#wifi!.remember(address)
  }
}

const PREVIEW = "ai.strawberry.berry.preview"
const STAMP = /^(\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}) /

/** The phone app's log, kept in logs/phone.log: everything Android logged under the app's uid, which holds its
 * JavaScript console, its web views and its crashes across restarts of the app. The phone keeps a ring that a busy
 * system turns over in a minute or two, so the ring is widened and the stream resumes from the last line kept, on
 * this run or an earlier one: a replug or a restart of the stack leaves no hole a ring of 16 MiB still covers. */
export class PhoneLog {
  readonly #adb: string
  readonly #run: AdbRun
  readonly #journal: Journal
  readonly #streams = new Map<string, Readonly<{ child: ChildProcess; uid: string }>>()
  readonly #hardware = new Map<string, string>()
  #last: string | undefined
  #ticks = 0

  constructor(adb: string, run: AdbRun, journal = new Journal("phone")) {
    this.#adb = adb; this.#run = run; this.#journal = journal
    this.#last = journal.tail().split("\n").reverse().map(line => STAMP.exec(line)?.[1]).find(stamp => stamp !== undefined)
  }

  async #uid(serial: string): Promise<string | undefined> {
    return /uid:(\d+)/.exec(await this.#run(["-s", serial, "shell", "pm", "list", "packages", "-U", PREVIEW]).catch(() => ""))?.[1]
  }

  /** A phone held over the cable and over Wi-Fi at once is one phone: adb lists it twice, its log is kept once. */
  async #phone(serial: string): Promise<string> {
    const known = this.#hardware.get(serial)
    if (known !== undefined) return known
    const hardware = (await this.#run(["-s", serial, "shell", "getprop", "ro.serialno"]).catch(() => "")).trim() || serial
    this.#hardware.set(serial, hardware)
    return hardware
  }

  /** Called with the phones that are ready: each gets one stream, and a stream whose app was installed anew follows
   * the new uid. */
  async hold(ready: readonly Phone[]): Promise<void> {
    const recheck = ++this.#ticks % 30 === 0
    for (const { serial, model } of ready) {
      const phone = await this.#phone(serial)
      const held = this.#streams.get(phone)
      if (held && !recheck) continue
      const uid = await this.#uid(serial)
      if (held && held.uid === uid) continue
      held?.child.kill("SIGKILL")
      if (uid === undefined) continue
      await this.#run(["-s", serial, "logcat", "-G", "16M"]).catch(() => {})
      const child = spawn(this.#adb, ["-s", serial, "logcat", "-v", "threadtime", `--uid=${uid}`, ...(this.#last ? ["-T", this.#last] : [])], { stdio: ["ignore", "pipe", "ignore"] })
      this.#streams.set(phone, { child, uid })
      this.#journal.write(`---- ${new Date().toISOString()} ${model} ${serial}: following ${PREVIEW} (uid ${uid})${this.#last ? ` from ${this.#last}` : ""} ----`)
      let rest = ""
      let resumed = this.#last
      child.stdout!.setEncoding("utf8")
      child.stdout!.on("data", (chunk: string) => {
        const lines = (rest + chunk).split(/\r?\n/)
        rest = lines.pop() ?? ""
        for (const line of lines) {
          const stamp = STAMP.exec(line)?.[1]
          // `-T` answers from its time inclusive: the lines of that instant are already kept.
          if (resumed !== undefined && stamp === resumed) continue
          resumed = undefined
          if (stamp) this.#last = stamp
          if (line) this.#journal.write(line)
        }
      })
      child.once("exit", () => { if (this.#streams.get(phone)?.child === child) this.#streams.delete(phone) })
    }
  }
  close(): void { for (const { child } of this.#streams.values()) child.kill("SIGKILL") }
}

if (import.meta.main) {
  const ports = (process.argv.length > 2 ? process.argv.slice(2) : [process.env["CLOUD_DEV_PORT"] ?? "8788"]).map(Number)
  if (ports.some(port => !Number.isInteger(port) || port < 1024 || port > 65534)) throw new Error("phone link: a port must be a number such as 8788")
  const adb = findAdb()
  if (!adb) { console.log("phone: no adb on this computer, so a phone does not reach this Cloud (BERRY_ADB names one)"); process.exit(0) }
  const memory = join(journalDirectory(), "phone-link.json")
  const wifi = process.env["BERRY_PHONE_WIFI"] === "off" ? undefined : {
    remembered: (): string | undefined => { try { const held = parseJson(readFileSync(memory, "utf8")) as { wifi?: unknown }; return typeof held.wifi === "string" && /^[\d.]+:\d+$/.test(held.wifi) ? held.wifi : undefined } catch { return undefined } },
    remember: (address: string): void => { try { mkdirSync(journalDirectory(), { recursive: true }); writeFileSync(memory, JSON.stringify({ wifi: address })) } catch { /* the next plug finds it again */ } },
  }
  const link = new PhoneLink(adbRun(adb), ports, undefined, undefined, wifi)
  const log = new PhoneLog(adb, adbRun(adb))
  // Started beside the Cloud's supervisor, it ends with it: a parent that is gone leaves no one to serve.
  const parent = process.ppid
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, () => { log.close(); process.exit(0) })
  for (;;) {
    if (process.ppid !== parent) { log.close(); process.exit(0) }
    await log.hold(await link.tick()).catch(() => {})
    await new Promise(resolve => setTimeout(resolve, 2000))
  }
}
