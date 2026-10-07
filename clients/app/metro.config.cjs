const { getDefaultConfig } = require('expo/metro-config')
const { resolve } = require('node:path')

const config = getDefaultConfig(__dirname)
config.watchFolders = [resolve(__dirname, '../../machine'), resolve(__dirname, '../../utils'),
  resolve(__dirname, '../../server'), resolve(__dirname, '../../cloud/client'),
  resolve(__dirname, '../shared'), resolve(__dirname, '../../node_modules/eventsource-parser')]
config.resolver.extraNodeModules = {
  ...config.resolver.extraNodeModules,
  '@berry/cloud-client': resolve(__dirname, '../../cloud/client'),
}
module.exports = config
