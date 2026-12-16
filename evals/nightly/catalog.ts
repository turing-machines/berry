import {workspaceVolumeImage} from '../scenarios/workspace-volume.ts'

export type NightCase = Readonly<{id: string; scenario: string; input?: Readonly<Record<string, unknown>>; exclusive?: boolean; repeat?: boolean}>
const api = (id: string, input?: Readonly<Record<string, unknown>>): NightCase => ({id: id.replaceAll('/', '-'), scenario: `evals/scenarios/${id}.ts`, ...(input ? {input} : {})})
export const canaries: readonly NightCase[] = [api('finite'), api('public-clients')]

export function apiCases(image: string | undefined): readonly NightCase[] {
  if (!image) throw new Error('Set BERRY_TEST_VOLUME_IMAGE to the local workspace volume test image ID')
  return [
    ...canaries, api('resident'), api('model-server'), api('mail-admission'),
    {...api('workspace-volume', {image: workspaceVolumeImage(image)}), exclusive: true},
    api('web-adapters'),
  ]
}

export const faultCases: readonly NightCase[] = ['pass', 'fail', 'exercise-error', 'cleanup-error', 'collect-error', 'partial', 'exit-child', 'pass']
  .map((mode, index) => ({id: `witness-${index}-${mode}`, scenario: 'evals/fixtures/lifecycle.ts', input: {mode}}))
