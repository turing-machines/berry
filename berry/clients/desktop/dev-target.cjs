const fs = require("node:fs")
const path = require("node:path")

/** An explicit loopback-only development target; ordinary distributions remain local. */
function devTargets(args) {
  const read = flag => {
    const values = args.filter(value => value.startsWith(flag))
    if (!values.length) return undefined
    if (values.length !== 1) throw new Error("Only one development target of each kind is allowed")
    const url = new URL(values[0].slice(flag.length))
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Development requires a loopback HTTP origin")
    return url.origin
  }
  const cloud = read("--berry-dev-cloud="), machine = read("--berry-dev-machine=")
  if (!cloud && !machine) return undefined
  if (!cloud || !machine || cloud === machine) throw new Error("Development requires distinct Cloud account and local machine origins")
  return { cloud, machine }
}

// A packaged launch is local unless this invocation explicitly selects development.
// Old development settings must never redirect an installed release to a dev stack.
function desktopTarget(args, file, { packaged = false } = {}) {
  const supplied = devTargets(args)
  if (args.includes("--berry-standalone")) {
    if (supplied) throw new Error("Standalone and Cloud development targets cannot be combined")
    fs.rmSync(file, { force: true })
    return undefined
  }
  if (supplied) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(`${file}.next`, JSON.stringify(supplied), { mode: 0o600 })
    fs.renameSync(`${file}.next`, file)
    return supplied
  }
  if (packaged) return undefined
  let stored
  try { stored = fs.readFileSync(file, "utf8") }
  catch (error) { if (error.code === "ENOENT") return undefined; throw error }
  const target = JSON.parse(stored)
  if (!target || typeof target.cloud !== "string" || typeof target.machine !== "string" || Object.keys(target).length !== 2) throw new Error("Invalid saved Desktop development target")
  return devTargets([`--berry-dev-cloud=${target.cloud}`, `--berry-dev-machine=${target.machine}`])
}

module.exports = { devTargets, desktopTarget }
