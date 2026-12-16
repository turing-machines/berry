// Addresses in a UI belong to one generation of a runtime.
export type RuntimeRef = Readonly<{runtimeId: string; generation: number}>
