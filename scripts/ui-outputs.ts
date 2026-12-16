import {readdirSync} from 'node:fs'
import {join} from 'node:path'

const fixed = ['catalog.json', 'client.js', 'style.css', 'stream.js', 'stream.d.ts', 'licenses.txt'].map(name => 'berry-ui/host/json-render/dist/' + name)
  .concat(['assets.json', 'berry-attachments.js', 'berry-drag-drop.js', 'berry-ui-browser.js', 'preview-licenses.txt', 'xterm.js', 'xterm.css', 'addon-fit.js'].map(name => 'berry-ui/host/dist/' + name))

export const previewDirectory = 'berry-ui/shared/generated'
export const previewModule = (name: string, form: 'runtime' | 'assets') => previewDirectory + '/' + name + '-' + form + '.ts'

// Build caching and qualification seal exactly the same generated closure.
// Adding a renderer must not leave its bytes outside the captured identity.
export const isPreviewOutput = (path: string): boolean => /^berry-ui\/shared\/generated\/[a-z]+-(runtime|assets)\.ts$/.test(path)
  || /^berry-ui\/host\/dist\/[a-z]+-runtime-[a-f0-9]{64}\.js$/.test(path)

export function uiOutputs(root: string): string[] {
  return fixed.concat([previewDirectory, 'berry-ui/host/dist'].flatMap(directory => {
    try {return readdirSync(join(root, directory)).map(name => directory + '/' + name).filter(isPreviewOutput)}
    catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return []}
  }))
}
