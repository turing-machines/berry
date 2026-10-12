const { getDefaultConfig } = require('expo/metro-config')
const { dirname, resolve } = require('node:path')

const config = getDefaultConfig(__dirname)
const cloudClient = dirname(require.resolve('@berry/cloud-client'))
config.watchFolders = [resolve(__dirname, '../../machine'), resolve(__dirname, '../../utils'),
  resolve(__dirname, '../../server'), resolve(__dirname, '../../adapters/webrtc'), resolve(__dirname, '../../adapters/log'), cloudClient,
  resolve(__dirname, '../shared'), resolve(__dirname, '../../node_modules/eventsource-parser')]
config.resolver.extraNodeModules = {
  ...config.resolver.extraNodeModules,
  '@berry/cloud-client': cloudClient,
}
module.exports = config
