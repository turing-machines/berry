import { Directory, File, Paths } from "expo-file-system"
import { Platform } from "react-native"
import { isAvailableAsync, shareAsync } from "expo-sharing"
import { randomUUID } from "expo-crypto"
import type { AccountClient } from "./account-client.ts"
import type { TransferResult } from "./transfer-result.ts"

export async function saveDownload(client: AccountClient, path: string, name: string, type: string): Promise<TransferResult> {
  return saveResponse(name, await client.download(path), type, 16 * 1024 ** 3)
}

export async function saveResponse(name: string, response: Response, type: string, maxBytes: number, share = false): Promise<TransferResult> {
  if (!response.ok || !response.body) throw new Error("Could not download this file.")
  const directory = new Directory(Paths.cache, randomUUID())
  directory.create()
  const file = new File(directory, name)
  const reader = response.body.getReader()
  let shared = false
  try {
    file.create()
    const writer = file.open()
    let bytes = 0
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        bytes += chunk.value.length
        if (bytes > maxBytes) throw new Error("This file exceeds the download limit. Save it from Berry on the web.")
        writer.writeBytes(chunk.value)
      }
    } finally { writer.close() }
    if (share || Platform.OS !== "android") {
      if (!await isAvailableAsync()) throw new Error("File sharing is unavailable on this device.")
      await shareAsync(file.uri, { mimeType: type, dialogTitle: share ? "Share file" : "Save file" })
      shared = true
      return "opened"
    } else {
      let destination: Directory
      try { destination = await Directory.pickDirectoryAsync() }
      catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ERR_PICKER_CANCELLED") return "cancelled"
        throw error
      }
      await file.copy(destination)
      return "saved"
    }
  }
  // A selected recipient can read after the share sheet closes; the OS owns cache eviction.
  finally { try { await reader.cancel() } finally { if (!shared && directory.exists) directory.delete() } }
}
