import {composeRoutines as compose} from '../native/compose.ts'
import {compositionLoader as loader, loadComposition as load} from '../native/load.ts'
import {contextPolicy} from './context-policy.ts'
import {readComposition} from '../native/build.ts'
import {isObject} from '../utils/object.ts'
import type {Json} from '../machine/memory/value.ts'
import type {AgentDeclarations} from '../machine/package.ts'

// Only host composition chooses defaults. Native binding accepts the same
// explicit policy for local, imported, installed and restored compositions.
export const composeRoutines = compose.bind(undefined, contextPolicy)
export const compositionLoader = loader.bind(undefined, contextPolicy)
export const loadComposition = load.bind(undefined, contextPolicy)

// Only the bounded upgrade of a previously retained assembly uses the former
// native entry metadata. New source and launcher discovery require manifests.
export function historicalAgents(read: (ref: string) => Json, root: string): AgentDeclarations | undefined {
  const value = read(root)
  if (!isObject(value) || value.implementation !== 'composition-v1') return
  const composition = readComposition(read, root), entry = composition.definition.entry
  if (entry === null) return
  const {definition} = composition.routines.find(routine => routine.definition.name === entry)!
  return {[entry]: {title: definition.title ?? definition.name, description: definition.description, entry}}
}
