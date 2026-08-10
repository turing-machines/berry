// The app's one out-of-root dependency is the wire contract (server/wire.ts,
// zero imports). Metro serves only projectRoot + watchFolders, so the contract's
// directory is watched explicitly — nothing else of the machine enters the bundle.
const { getDefaultConfig } = require("expo/metro-config")
const path = require("path")

const config = getDefaultConfig(__dirname)
config.watchFolders = [path.resolve(__dirname, "..", "server")]
module.exports = config
