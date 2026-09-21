import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs"
import { availableParallelism } from "node:os"
import { join, resolve } from "node:path"
import { adbPath, adbRun, findAdb, phones } from "./phone-link.ts"

const root = resolve(import.meta.dirname, "../clients/app")

abstract class MobileBuild {
  protected run(command: string, args: string[], cwd = root): void {
    console.log(`mobile: ${command} ${args.join(" ")}`)
    const result = spawnSync(command, args, { cwd, stdio: "inherit", timeout: 40 * 60_000,
      env: { ...process.env, BERRY_MOBILE_CHANNEL: "preview", NODE_ENV: "production", CI: "1" },
      ...(process.platform === "win32" && /\.cmd$|\.bat$/.test(command) ? { shell: true } : {}) })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(`Mobile build failed (${result.status})`)
  }
  protected prebuild(platform: "android" | "ios"): void {
    this.run(process.platform === "win32" ? "npx.cmd" : "npx", ["--no-install", "expo", "prebuild", "--platform", platform, ...(platform === "android" ? ["--no-install"] : [])])
  }
  abstract build(): void | Promise<void>
}

class AndroidPreview extends MobileBuild {
  readonly #install: boolean
  constructor(install: boolean) { super(); this.#install = install }
  async build(): Promise<void> {
    this.prebuild("android")
    this.run(process.platform === "win32" ? "gradlew.bat" : "./gradlew", [":app:assembleRelease", "--console=plain", `--max-workers=${Math.min(4, availableParallelism())}`,
      "-PreactNativeArchitectures=arm64-v8a,x86_64"], join(root, "android"))
    const source = join(root, "android/app/build/outputs/apk/release/app-release.apk")
    const output = join(root, "build/android")
    mkdirSync(output, { recursive: true })
    cpSync(source, join(output, "Berry-Android-preview.apk"))
    const windows = process.platform === "win32" ? "C:\\Berry" : "/mnt/c/Berry"
    if (existsSync(windows)) cpSync(source, join(windows, "Berry-Android-preview.apk"))
    console.log(`mobile: installable preview APK: ${join(output, "Berry-Android-preview.apk")}`)
    if (this.#install) await this.#onPhones(join(output, "Berry-Android-preview.apk"))
  }
  /** The built preview replaces the one on every phone adb holds, and opens: an update keeps the phone's sign-in. */
  async #onPhones(apk: string): Promise<void> {
    const adb = findAdb()
    if (!adb) throw new Error("No adb on this computer: install the Android platform tools, or name one with BERRY_ADB")
    const run = adbRun(adb)
    // A phone held over the cable and over Wi-Fi is listed twice and installed once.
    const ready = new Map<string, (typeof listed)[number]>()
    const listed = phones(await run(["devices", "-l"], 15_000)).filter(phone => phone.state === "device")
    for (const phone of listed) {
      const identity = (await run(["-s", phone.serial, "shell", "getprop", "ro.serialno"]).catch(() => "")).trim() || phone.serial
      if (!ready.has(identity) || !phone.serial.includes(":")) ready.set(identity, phone)
    }
    if (!ready.size) throw new Error("No phone is ready: plug one in and allow USB debugging on it, or let `npm run dev` hold it over Wi-Fi")
    for (const phone of ready.values()) {
      console.log(`mobile: installing on ${phone.model}`)
      await run(["-s", phone.serial, "install", "-r", adbPath(adb, apk)], 5 * 60_000)
      await run(["-s", phone.serial, "shell", "am", "force-stop", "ai.strawberry.berry.preview"])
      await run(["-s", phone.serial, "shell", "am", "start", "-n", "ai.strawberry.berry.preview/.MainActivity"])
    }
  }
}

class IosSimulator extends MobileBuild {
  build(): void {
    if (process.platform !== "darwin") throw new Error("Local iOS compilation requires macOS and Xcode. Use the macOS CI build or the EAS simulator profile from this computer.")
    this.prebuild("ios")
    const workspace = readdirSync(join(root, "ios")).find(name => name.endsWith(".xcworkspace"))
    if (!workspace) throw new Error("Expo did not generate an Xcode workspace")
    this.run("xcodebuild", ["-workspace", workspace, "-scheme", workspace.slice(0, -".xcworkspace".length), "-configuration", "Release", "-sdk", "iphonesimulator",
      "-derivedDataPath", join(root, "build/ios"), "CODE_SIGNING_ALLOWED=NO", "build"], join(root, "ios"))
  }
}

const platform = process.argv[2]
if (platform !== "android" && platform !== "ios") throw new Error("Choose android (installable preview) or ios (simulator)")
const build = platform === "android" ? new AndroidPreview(process.argv.includes("--install")) : new IosSimulator()
await build.build()
