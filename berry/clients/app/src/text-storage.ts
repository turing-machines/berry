export interface TextStorage {
  read(): Promise<string | null>
  write(value: string): Promise<void>
}
