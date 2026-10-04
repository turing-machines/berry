export type SandboxConfiguration = Readonly<{image: string; memoryMB?: number; cpus?: number; pids?: number; temporaryMB?: number; fileMB?: number; processes?: number; workspaceMB?: number}>
