const path = require("node:path")

class PackageArchive {
  #tool
  command
  constructor(tool, command) { this.#tool = tool; this.command = command }
  // An installer's archive is hundreds of megabytes: on a slow disk its extraction outlived the helpers' two-minute
  // bound and the update was refused (a Windows runner, 2026-09-23: 135 s). It keeps a bound of its own.
  async extract(file, directory, signal, selectors = [], type) {
    await this.command.run(this.#tool, ["x", "-y", "-bd", "-bso0", "-bsp0", `-o${directory}`, ...(type ? [`-t${type}`] : []), file, ...selectors], { cwd: directory, signal, timeout: 600_000 })
  }
}

class NsisArchive extends PackageArchive {
  extension = ".exe"
  #arch
  constructor(tool, command, arch) { super(tool, command); this.#arch = arch }
  async unpack(file, directory, signal) {
    const embedded = `$PLUGINSDIR/app-${this.#arch === "x64" ? "64" : "ARM64"}.7z`
    await this.extract(file, directory, signal, [embedded])
    await this.extract(path.join(directory, embedded), directory, signal, ["resources/runtime/*"])
    return path.join(directory, "resources", "runtime")
  }
}

class MacArchive extends PackageArchive {
  extension = ".zip"
  #installed
  constructor(tool, command, installed) { super(tool, command); this.#installed = installed }
  async unpack(file, directory, signal) {
    await this.extract(file, directory, signal)
    const application = path.join(directory, "Berry.app")
    // Match the installed application's designated requirement, including its owner.
    // Squirrel's signature verification otherwise happens only after quitAndInstall.
    const installed = await this.command.run("/usr/bin/codesign", ["-d", "-r-", this.#installed], { cwd: directory, signal })
    const requirement = /(?:^|\n)designated => ([^\r\n]+)/.exec(installed.stderr)?.[1]
    if (!requirement) throw new Error("The installed signing requirement is unavailable")
    await this.command.run("/usr/bin/codesign", ["--verify", "--deep", "--strict", "-R", requirement, application], { cwd: directory, signal })
    return path.join(application, "Contents", "Resources", "runtime")
  }
}

class AppImageArchive extends PackageArchive {
  extension = ".AppImage"
  async unpack(file, directory, signal) {
    // 7-Zip scans the AppImage for its SquashFS payload without executing its loader.
    await this.extract(file, directory, signal, ["resources/runtime/*"], "SquashFS")
    return path.join(directory, "resources", "runtime")
  }
}

function packageArchive({ platform, arch, tool, command, installed }) {
  if (!["x64", "arm64"].includes(arch)) throw new Error("Unsupported update architecture")
  if (platform === "win32") return new NsisArchive(tool, command, arch)
  if (platform === "darwin") return new MacArchive(tool, command, installed)
  if (platform === "linux") return new AppImageArchive(tool, command)
  throw new Error("Unsupported update platform")
}
module.exports = { packageArchive }
