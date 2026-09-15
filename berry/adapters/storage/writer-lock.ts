/** Host authority for a physical machine directory, independent of its graph. */
export interface WriterLock { close(): Promise<void> }
export interface WriterLocks { acquire(directory: string, signal?: AbortSignal): Promise<WriterLock> }

// Reset preserves the locked inode. Unlinking a held lock permits a second
// writer to lock a new inode at the same pathname.
export const WRITER_LOCK_FILE = ".runtime.lock"
