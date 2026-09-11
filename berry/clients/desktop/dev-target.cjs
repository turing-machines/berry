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
module.exports = { devTargets }
