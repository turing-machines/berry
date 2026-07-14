// The app consumes the SDK from ../sdk WITHOUT copying it (the reference
// stack's monorepo shape): metro watches EXACTLY what the app consumes —
// the SDK and the workspace node_modules, never the workspace root. The
// root holds runtime trees (cloud/.dev is living machine disks) whose
// churn must not reach the bundler's watcher: a directory deleted between
// walk and watch kills metro, and a machine's disk churns by design. The
// SDK's arch-check rule (self-contained by law) guarantees it drags
// nothing node-flavored in with it.
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '..');

const config = getDefaultConfig(projectRoot);
config.watchFolders = [
    path.resolve(workspaceRoot, 'sdk'),
    path.resolve(workspaceRoot, 'node_modules'),
];
config.resolver.nodeModulesPaths = [
    path.resolve(projectRoot, 'node_modules'),
    path.resolve(workspaceRoot, 'node_modules'),
];
module.exports = config;
