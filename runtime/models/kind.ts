export const modelKinds = Object.freeze(['generation', 'classification', 'embedding'] as const)
export type ModelKind = typeof modelKinds[number]

export function isModelKind(value: unknown): value is ModelKind {return modelKinds.some(kind => kind === value)}
