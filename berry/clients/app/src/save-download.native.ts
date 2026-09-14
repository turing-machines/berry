import { File, Paths } from "expo-file-system"
import { isAvailableAsync, shareAsync } from "expo-sharing"
import { randomUUID } from "expo-crypto"
import type { AccountClient } from "./account-client.ts"

export async function saveDownload(client: AccountClient, path: string, name: string, type: string): Promise<void> {
  await saveResponse(name, await client.download(path), type, 16 * 1024 ** 3)
}

export async function saveResponse(name: string, response: Response, type: string, maxBytes: number): Promise<void> {
  if (!await isAvailableAsync()) throw new Error("File sharing is unavailable on this device.")
  if (!response.ok || !response.body) throw new Error("Could not download this file.")
  const file = new File(Paths.cache, `${randomUUID()}-${name}`)
  const reader = response.body.getReader()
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
    await shareAsync(file.uri, { mimeType: type, dialogTitle: "Save file" })
  }
  finally { try { await reader.cancel() } finally { if (file.exists) file.delete() } }
}
