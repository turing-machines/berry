import { createHash, randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { chmod, link, mkdir, open, realpath, unlink, writeFile } from "node:fs/promises"
import { isIP } from "node:net"
import { isAbsolute, join } from "node:path"

function contents(dns: readonly string[]): string {
  if (!dns.length || dns.length > 3 || dns.some(address => !isIP(address))) throw new Error("resolver needs explicit IP addresses")
  return dns.map(address => `nameserver ${address}\n`).join("") + "options timeout:2 attempts:2\n"
}

/** One immutable, public configuration file; never a general host-file mount. */
export class DockerResolver {
  readonly path: string
  readonly #directory: string
  readonly #dns: readonly string[]

  constructor(directory: string, dns: readonly string[]) {
    if (!isAbsolute(directory)) throw new Error("resolver needs an absolute configuration directory")
    this.#directory = directory
    this.#dns = Object.freeze([...dns])
    this.path = join(directory, `${createHash("sha256").update(contents(dns)).digest("hex")}.conf`)
  }

  async prepare(): Promise<void> {
    await mkdir(this.#directory, { recursive: true, mode: 0o700 })
    const temporary = join(this.#directory, `.${randomUUID()}.tmp`)
    try {
      await writeFile(temporary, contents(this.#dns), { flag: "wx", mode: 0o600 })
      // The control service uses a private umask; the capsule UID must read this public file.
      await chmod(temporary, 0o444)
      try { await link(temporary, this.path) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error }
    } finally { await unlink(temporary).catch(error => { if (error.code !== "ENOENT") throw error }) }
    await DockerResolver.verify(this.path, this.#dns)
  }

  static async verify(path: string, dns: readonly string[]): Promise<void> {
    const expected = contents(dns)
    if (!isAbsolute(path) || await realpath(path) !== path) throw new Error("resolver must be a canonical regular file")
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size !== Buffer.byteLength(expected) || (process.platform !== "win32" && (stat.mode & 0o777) !== 0o444)) throw new Error("resolver must be an immutable configuration file readable by the capsule UID")
      if (await file.readFile("utf8") !== expected) throw new Error("resolver contents differ from explicit DNS configuration")
    } finally { await file.close() }
  }
}
