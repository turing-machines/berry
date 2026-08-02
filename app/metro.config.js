// The app imports the core's pure readers (src/core) from the repo root —
// ONE interpretation library for the machine and every display, or a
// projection drifts into lying about the tape. Metro must watch the root;
// expo/metro-config (SDK 52+) resolves the rest.
const { getDefaultConfig } = require('expo/metro-config')
const path = require('path')

const config = getDefaultConfig(__dirname)
config.watchFolders = [path.resolve(__dirname, '..')]
module.exports = config
