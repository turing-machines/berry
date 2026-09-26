const { getDefaultConfig } = require('expo/metro-config')
const { resolve } = require('node:path')

const config = getDefaultConfig(__dirname)
config.watchFolders = [resolve(__dirname, '../../machine'), resolve(__dirname, '../../utils')]
module.exports = config
