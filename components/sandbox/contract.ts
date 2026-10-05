export type SandboxConfiguration = Readonly<{image: string; memoryMB?: number; cpus?: number; pids?: number; temporaryMB?: number; fileMB?: number; processes?: number; workspaceMB?: number}>

// The daemon may retain an allocated subject; failure is not proof of cleanup.
export class SandboxUncertain extends Error {}
