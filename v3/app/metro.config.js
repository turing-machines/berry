// This surface reads the machine's own conventions straight from `aci/` —
// the marked-fence screen among them — so one law has one implementation
// instead of a copy on each side of the wire. Metro's project root is this
// app, so the repository above it must be watched explicitly.
import { getDefaultConfig } from "expo/metro-config.js"
import path from "node:path"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const repository = path.resolve(here, "..")

const config = getDefaultConfig(here)
config.watchFolders = [repository]
config.resolver.nodeModulesPaths = [path.join(here, "node_modules"), path.join(repository, "node_modules")]

export default config
