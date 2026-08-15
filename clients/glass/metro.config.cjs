// The app's one out-of-root dependency is the wire contract (server/wire.ts,
// zero imports). Metro serves only projectRoot + watchFolders, so the contract's
// directory is watched explicitly — nothing else of the machine enters the bundle.
const { getDefaultConfig } = require("expo/metro-config")
const path = require("path")

const config = getDefaultConfig(__dirname)
config.watchFolders = [path.resolve(__dirname, "..", "..", "server"), path.resolve(__dirname, "..", "packages")]
// Out-of-root watched files (the client packages) resolve their surface
// stack (react-native-web, react) from the glass's OWN node_modules —
// hierarchical lookup from clients/packages/ climbs past it.
config.resolver.nodeModulesPaths = [path.resolve(__dirname, "node_modules")]
module.exports = config
