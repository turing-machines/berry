import {readFileSync} from 'node:fs'
import {readComponentDescriptor, type ComponentPackage} from '../machine/components.ts'
import {parseYaml} from '../utils/yaml.ts'
import {isObject} from '../utils/object.ts'

// A shipped package's manifest owns its declaration. Reading that declaration
// never imports the implementation or acquires its operational dependencies.
export function componentDescriptor(manifest: URL): ComponentPackage {
  const value = parseYaml(readFileSync(manifest, 'utf8'), 'Invalid component package manifest')
  if (!isObject(value) || !isObject(value.component)) throw new Error('Missing shipped component declaration')
  return readComponentDescriptor(value.component.descriptor)
}
