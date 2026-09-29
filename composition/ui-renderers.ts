import {htmlFiles} from '../routines/html.ts'
import type {ResourceContent} from '../routines/resources.ts'

// Host-installed rendering code consumes packaged bytes. It cannot select an
// agent, grant an action or acknowledge work. Native publication owns those.
// Additional formats pin their renderer contract version in retained content.
export interface UIRenderer {
  readonly format: string
  readonly version: string
  prepare(resources: readonly ResourceContent[], index: string): ReturnType<typeof htmlFiles> | Promise<ReturnType<typeof htmlFiles>>
}

export const htmlRenderer: UIRenderer = {format:'html',version:'html-v1',prepare:htmlFiles}
