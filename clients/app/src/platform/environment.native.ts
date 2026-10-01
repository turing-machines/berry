import { fetch as request } from 'expo/fetch'
import { randomUUID } from 'expo-crypto'
import { getDocumentAsync } from 'expo-document-picker'
import { File, Paths } from 'expo-file-system'
import { shareAsync } from 'expo-sharing'
import * as SecureStore from 'expo-secure-store'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { AppState, Linking } from 'react-native'
import type { Environment } from './environment.ts'
import type { Connection } from '../../../shared/api.ts'
import type { Part } from '../../../../machine/ports/content.ts'

export const environment: Environment = {
  request: request as typeof fetch,
  identity: randomUUID,
  viewId: 'main',
  browserHostAvailable: true,
  initialDestination: Linking.getInitialURL().then(value => value ?? undefined).catch(() => undefined),
  onDestination: listener => {
    const subscription = Linking.addEventListener('url', event => listener(event.url))
    return () => subscription.remove()
  },
  onResume: listener => {
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') listener() })
    return () => subscription.remove()
  },
  storage: { read: key => AsyncStorage.getItem(`berry:${key}`), write: (key, value) => AsyncStorage.setItem(`berry:${key}`, value) },
  connection: async () => {
    const value = await SecureStore.getItemAsync('berry.connection')
    return value === null ? null : JSON.parse(value) as Connection
  },
  saveConnection: async connection => {
    if (connection) await SecureStore.setItemAsync('berry.connection', JSON.stringify(connection))
    else await SecureStore.deleteItemAsync('berry.connection')
  },
  download: async part => {
    const file = new File(Paths.cache, `${randomUUID()}-${(part.filename ?? 'attachment').replace(/[^a-zA-Z0-9._-]/g, '_')}`)
    try {
      if ('raw' in part) file.write(part.raw, { encoding: 'base64' })
      else {
        const response = await request(part.url, { signal: AbortSignal.timeout(30_000) })
        if (!response.ok) throw new Error('File download failed')
        const bytes = await response.arrayBuffer()
        if (bytes.byteLength > 8_388_608) throw new Error('File exceeds download limit')
        file.write(new Uint8Array(bytes))
      }
      await shareAsync(file.uri, { mimeType: part.mediaType })
    } finally { if (file.exists) file.delete() }
  },
  pick: async () => {
    const result = await getDocumentAsync({ multiple: true, copyToCacheDirectory: true })
    if (result.canceled) return []
    const files = result.assets.map(asset => ({ asset, file: new File(asset.uri) }))
    if (files.reduce((size, { file }) => size + file.size, 0) > 3 * 1024 * 1024) throw new Error('Choose attachments totaling less than 3 MiB')
    const parts: Part[] = []
    for (const { asset, file } of files) parts.push({ mediaType: asset.mimeType?.toLowerCase() || 'application/octet-stream', raw: await file.base64(), filename: asset.name })
    return parts
  },
}
