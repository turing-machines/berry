/** A browser or share sheet cannot prove that the person kept a file. */
export type TransferResult = "saved" | "started" | "opened" | "cancelled" | "copied"
export const transferWords = (result: TransferResult): string => ({
  saved: "File saved in the folder you chose.",
  started: "Download started. Check your downloads.",
  opened: "Share options closed. You can open them again if needed.",
  cancelled: "Cancelled. Your file is still available in Berry.",
  copied: "Page link copied.",
})[result]
