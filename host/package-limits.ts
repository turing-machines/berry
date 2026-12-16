import type {ArchiveLimits} from '../adapters/files/archive.ts'

export type PackageLimits = ArchiveLimits & Readonly<{
  valueBytes: number
}>

// Single SSOT for package archive, workspace directory capture, and runtime value bounds.
export const packageLimits: PackageLimits = Object.freeze({
  maxArchiveBytes: 64 * 1024 * 1024,
  maxUnpackedBytes: 128 * 1024 * 1024,
  maxFiles: 4096,
  maxFileBytes: 32 * 1024 * 1024,
  valueBytes: 8 * 1024 * 1024,
})
