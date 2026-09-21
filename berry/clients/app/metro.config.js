// Shared sources: the client imports the wire (types + consts) straight
// from the server tree — one statement of the protocol, no copies.
const { getDefaultConfig } = require("expo/metro-config")
const path = require("path")
require("./pdf-assets.cjs")()
require("./diagram-assets.cjs")()

const config = getDefaultConfig(__dirname)
config.watchFolders = [path.resolve(__dirname, "../..")]
module.exports = config
