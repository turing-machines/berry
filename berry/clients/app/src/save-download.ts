import type { AccountClient } from "./account-client.ts"
import type { TransferResult } from "./transfer-result.ts"

export async function saveDownload(client: AccountClient, path: string, name: string, _type: string): Promise<TransferResult> {
  // The browser download manager streams authenticated same-origin bytes to disk.
  const link = document.createElement("a")
  link.href = client.downloadAddress(path); link.download = name
  document.body.appendChild(link); link.click(); link.remove()
  return "started"
}
