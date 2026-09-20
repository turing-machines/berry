import { setStringAsync } from "expo-clipboard"

/** Puts words on the system clipboard and says whether they stand there. */
export const writeClipboard = (text: string): Promise<boolean> => setStringAsync(text).catch(() => false)
