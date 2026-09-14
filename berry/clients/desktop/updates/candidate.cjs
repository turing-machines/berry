const fs = require("node:fs/promises")
const { createReadStream } = require("node:fs")
const path = require("node:path")
const { createHash } = require("node:crypto")

async function checksum(file, signal) {
  const hash = createHash("sha512")
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk)
  return hash.digest("base64")
}

/** Inspects code from the delivered artifact, never the currently installed reader. */
class UpdateCandidate {
  #archive
  #command
  #directory
  #platform
  #arch
  #staged
  constructor({ archive, command, directory, platform, arch }) {
    this.#archive = archive; this.#command = command; this.#directory = directory; this.#platform = platform; this.#arch = arch
  }
  async stage(event, signal) {
    await this.clear()
    const files = event.files?.filter(file => new URL(file.url, "https://release.invalid/").pathname.toLowerCase().endsWith(this.#archive.extension.toLowerCase()))
    const info = files?.length === 1 ? files[0] : undefined
    if (!info || typeof info.sha512 !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(info.sha512)
      || typeof event.downloadedFile !== "string" || !path.isAbsolute(event.downloadedFile)) throw new Error("The update has no unique verified package")
    const stat = await fs.lstat(event.downloadedFile)
    if (!stat.isFile() || stat.size > 4 * 1024 ** 3 || (info.size !== undefined && info.size !== stat.size)) throw new Error("The update package has an invalid size")
    if (await checksum(event.downloadedFile, signal) !== info.sha512) throw new Error("The update package changed after download")
    await fs.mkdir(this.#directory, { recursive: true, mode: 0o700 })
    const directory = await fs.mkdtemp(path.join(this.#directory, "candidate-"))
    try {
      const file = path.join(directory, `package${this.#archive.extension}`)
      await fs.copyFile(event.downloadedFile, file)
      if (await checksum(file, signal) !== info.sha512) throw new Error("The update copy failed verification")
      signal.throwIfAborted()
      const runtime = await this.#archive.unpack(file, directory, signal)
      const resolved = await fs.realpath(runtime)
      const boundary = await fs.realpath(directory)
      if (!resolved.startsWith(boundary + path.sep)) throw new Error("The candidate runtime escaped its package")
      const release = JSON.parse(await fs.readFile(path.join(runtime, "release.json"), "utf8"))
      if (release.version !== event.version || release.platform !== this.#platform || release.arch !== this.#arch) throw new Error("The update does not match this release and platform")
      const executable = path.join(runtime, "node", ...(this.#platform === "win32" ? ["node.exe"] : ["bin", "node"]))
      const probe = path.join(runtime, "dist", "composition", "runtime-probe.js")
      for (const entry of [executable, probe]) {
        if (!(await fs.realpath(entry)).startsWith(resolved + path.sep)) throw new Error("The candidate entrypoint escaped its runtime")
      }
      signal.throwIfAborted()
      this.#staged = { directory, runtime, executable, probe, file: event.downloadedFile, sha512: info.sha512 }
    } catch (error) { await fs.rm(directory, { recursive: true, force: true }); throw error }
  }
  async inspect({ directory, head }, signal) {
    const candidate = this.#staged
    if (!candidate || !path.isAbsolute(directory)) throw new Error("The candidate runtime is not ready")
    signal.throwIfAborted()
    try {
      const result = await this.#command.run(candidate.executable, ["--permission", `--allow-fs-read=${candidate.runtime}`, `--allow-fs-read=${directory}`, candidate.probe, directory], { cwd: candidate.runtime, signal })
      const receipt = JSON.parse(result.stdout)
      if (receipt?.version !== 1 || receipt.compatible !== true || !Number.isSafeInteger(receipt.storage)
        || (head !== undefined && receipt.head !== head)) throw new Error("The candidate cannot open the current machine")
      await this.confirm(signal)
      return receipt
    } catch (cause) { throw Object.assign(new Error("The candidate cannot open the current machine"), { code: "update_incompatible", cause }) }
  }
  async confirm(signal) {
    if (!this.#staged || await checksum(this.#staged.file, signal) !== this.#staged.sha512) throw new Error("The installer changed after compatibility inspection")
  }
  async clear() {
    const candidate = this.#staged
    this.#staged = undefined
    if (candidate) await fs.rm(candidate.directory, { recursive: true, force: true })
  }
}
module.exports = { UpdateCandidate }
