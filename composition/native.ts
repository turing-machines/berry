import {composeRoutines as compose} from '../native/compose.ts'
import {compositionLoader as loader, loadComposition as load} from '../native/load.ts'
import {contextPolicy} from './context-policy.ts'

// Only host composition chooses defaults. Native binding accepts the same
// explicit policy for local, imported, installed and restored compositions.
export const composeRoutines = compose.bind(undefined, contextPolicy)
export const compositionLoader = loader.bind(undefined, contextPolicy)
export const loadComposition = load.bind(undefined, contextPolicy)
