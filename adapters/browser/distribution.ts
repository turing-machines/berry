import {basename, join} from 'node:path'

// Chromium loads sibling DLLs and starts child processes using Win32 paths.
// Keep the bundled browser at the release root, outside the npm package tree.
export const bundledBrowsers = (directory: string) => join(directory, 'browsers')

// Windows loads Chromium's DLLs and resources by absolute path. Keep its
// executable directory independent of Playwright's revision and archive names.
export const bundledChromium = (directory: string, executable: string) =>
  process.platform === 'win32' ? join(directory, basename(executable)) : executable
