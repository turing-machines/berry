import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs"
import { availableParallelism } from "node:os"
import { join, resolve } from "node:path"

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
  abstract build(): void
}

class AndroidPreview extends MobileBuild {
  build(): void {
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
const build = platform === "android" ? new AndroidPreview() : new IosSimulator()
build.build()
