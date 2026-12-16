// An opened representation, independent of its storage and transport. An ETag
// identifies these exact bytes; it is not necessarily a content digest.
export type FileReader = Readonly<{size: number; etag: string;
  read(offset: number, length: number, signal: AbortSignal): AsyncIterable<Uint8Array>
  close(): Promise<void>}>
export type FileContent = FileReader & Readonly<{mediaType: string; filename: string}>
