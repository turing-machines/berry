// The client owns the meaning and scope of its keys; platform adapters supply
// persistence. This contract does not imply a shared store across windows.
export interface Storage {
  read(key: string): Promise<string | null>
  write(key: string, value: string): Promise<void>
  keys?(): Promise<readonly string[]>
  remove?(key: string): Promise<void>
}
