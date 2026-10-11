import {File, Paths} from 'expo-file-system'
import {randomUUID} from 'expo-crypto'
import {shareAsync} from 'expo-sharing'

export async function saveAccountExport(text: string): Promise<void> {
  const file = new File(Paths.cache, `berry-account-${randomUUID()}.json`)
  try {file.write(text); await shareAsync(file.uri, {mimeType: 'application/json'})}
  finally {if (file.exists) file.delete()}
}
