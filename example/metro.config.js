const path = require('path')
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config')

const root = path.resolve(__dirname, '..')
const pak = require('../package.json')

// Resolve the library from its source so changes are picked up without a rebuild,
// and force a single copy of react / react-native / nitro-modules.
const sharedModules = ['react', 'react-native', 'react-native-nitro-modules']

const config = {
  watchFolders: [root],
  resolver: {
    extraNodeModules: {
      [pak.name]: root,
      ...Object.fromEntries(
        sharedModules.map((name) => [name, path.join(__dirname, 'node_modules', name)])
      ),
    },
  },
}

module.exports = mergeConfig(getDefaultConfig(__dirname), config)
