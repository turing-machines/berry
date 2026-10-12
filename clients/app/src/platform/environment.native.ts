import { fetch as request } from 'expo/fetch'
import {randomUUID, getRandomBytes, digestStringAsync, CryptoDigestAlgorithm, CryptoEncoding} from 'expo-crypto'
import * as WebBrowser from 'expo-web-browser'
import { getDocumentAsync } from 'expo-document-picker'
import { File, Paths } from 'expo-file-system'
import { shareAsync } from 'expo-sharing'
import * as SecureStore from 'expo-secure-store'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { AppState, Linking, Share } from 'react-native'
import type { Environment } from './contracts.ts'
import type { Connection } from '../../../shared/api.ts'
import {attachmentLimit, attachmentLimitMessage} from '../attachment.ts'
import {destination, destinationURL, parseDestination, type Destination} from '../../../shared/destination.ts'
import {ClientLogging} from '../../../shared/logging.ts'
import {AccountSession} from '../../../shared/account-session.ts'
import {defaultCloud} from '../../../../server/account.ts'

const listeners = new Set<(target: Destination) => void>()
const base64url = (value: string) => value.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const accountSession = new AccountSession({request: request as typeof fetch,
  secret: {read: key => SecureStore.getItemAsync(key), write: (key, value) => SecureStore.setItemAsync(key, value), remove: key => SecureStore.deleteItemAsync(key)},
  random: () => base64url(btoa(String.fromCharCode(...getRandomBytes(32)))),
  digest: async value => base64url(await digestStringAsync(CryptoDigestAlgorithm.SHA256, value, {encoding: CryptoEncoding.BASE64})),
  authenticate: async (url, callback, signal) => {
    signal.throwIfAborted()
    let cancelled!: () => void
    const stop = new Promise<never>((_resolve, reject) => {cancelled = () => {
      try {WebBrowser.dismissAuthSession()} catch { /* Some Android browser sessions close through their own Back control. */ }
      reject(new Error('Sign-in was cancelled or timed out'))
    }})
    signal.addEventListener('abort', cancelled, {once: true})
    try {
      const result = await Promise.race([WebBrowser.openAuthSessionAsync(url, callback), stop])
      return result.type === 'success' ? result.url : null
    } finally {signal.removeEventListener('abort', cancelled)}
  },
})

export const environment: Environment = {
  diagnostics: new ClientLogging({runId: randomUUID(), write: async line => {console.info(line.trimEnd())}}),
  request: request as typeof fetch,
  browserAccount: {origin: process.env.EXPO_PUBLIC_BERRY_CLOUD_ORIGIN ?? defaultCloud.origin, returnOrigin: process.env.EXPO_PUBLIC_BERRY_APP_ORIGIN ?? defaultCloud.applicationOrigin,
    request: accountSession.request, social: accountSession.social},
  identity: randomUUID,
  presentation: {
    viewId: 'main', dedicated: false, initial: undefined, placements: ['main'],
    open: async (target, placement) => {
      if (placement !== 'main') return {status: 'unsupported'}
      for (const listener of listeners) listener(destination(target))
      return {status: 'presented', placement}
    },
    onDestination: listener => {
      listeners.add(listener)
      let live = true
      const receive = (url: string) => {
        if (!live) return
        try { listener(parseDestination(url)) } catch { /* Untrusted links cannot alter a connection or start work. */ }
      }
      void Linking.getInitialURL().then(url => { if (url?.startsWith('berry://')) receive(url) })
      const subscription = Linking.addEventListener('url', event => receive(event.url))
      return () => { live = false; listeners.delete(listener); subscription.remove() }
    },
    share: async target => { await Share.share({message: destinationURL(target)}) },
  },
  onResume: listener => {
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') listener() })
    return () => subscription.remove()
  },
  storage: { read: key => AsyncStorage.getItem(`berry:${key}`), write: (key, value) => AsyncStorage.setItem(`berry:${key}`, value),
    keys: async () => (await AsyncStorage.getAllKeys()).filter(key => key.startsWith('berry:')).map(key => key.slice(6)) },
  connection: async () => {
    const value = await SecureStore.getItemAsync('berry.connection')
    return value === null ? null : JSON.parse(value) as Connection
  },
  saveConnection: async connection => {
    if (connection) await SecureStore.setItemAsync('berry.connection', JSON.stringify(connection))
    else await SecureStore.deleteItemAsync('berry.connection')
  },
  media: async (part, api, signal) => {
    if (part.bytes > attachmentLimit) throw new Error('Attachment exceeds the 100 MiB client download limit')
    const file = new File(Paths.cache, `${randomUUID()}-${part.filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`)
    file.create()
    const handle = file.open()
    try {
      let length = 0
      for await (const bytes of api.file(part.file.$ref, signal)) {
        length += bytes.length
        if (length > part.bytes) throw new Error('Retained attachment exceeds its declared size')
        handle.writeBytes(bytes)
      }
      signal.throwIfAborted()
      if (length !== part.bytes) throw new Error('Retained attachment size does not match its reference')
    } catch (error) {handle.close(); if (file.exists) file.delete(); throw error}
    handle.close()
    return {part: {url: file.uri, mediaType: part.mediaType, filename: part.filename}, release: () => {if (file.exists) file.delete()}}
  },
  download: async (part, api) => {
    if ('file' in part) {
      const source = await environment.media(part, api, AbortSignal.timeout(300000))
      try {await shareAsync('url' in source.part ? source.part.url : '', {mimeType: part.mediaType})}
      finally {source.release()}
      return
    }
    const file = new File(Paths.cache, `${randomUUID()}-${(part.filename ?? 'attachment').replace(/[^a-zA-Z0-9._-]/g, '_')}`)
    try {
      if ('raw' in part) file.write(part.raw, { encoding: 'base64' })
      else {
        const response = await request(part.url, { signal: AbortSignal.timeout(30_000) })
        if (!response.ok) throw new Error('File download failed')
        const bytes = await response.arrayBuffer()
        if (bytes.byteLength > attachmentLimit) throw new Error('File exceeds download limit')
        file.write(new Uint8Array(bytes))
      }
      await shareAsync(file.uri, { mimeType: part.mediaType })
    } finally { if (file.exists) file.delete() }
  },
  pickBundle: async maximum => {
    const result = await getDocumentAsync({multiple: false, copyToCacheDirectory: true})
    if (result.canceled) return null
    const asset = result.assets[0]!, file = new File(asset.uri)
    try {
      if (file.size > maximum) throw new Error(`Choose a bundle smaller than ${maximum / 1024 / 1024} MiB`)
      return {name: asset.name, bytes: await file.bytes()}
    } finally {if (file.exists) file.delete()}
  },
  pick: async maximum => {
    const result = await getDocumentAsync({ multiple: true, copyToCacheDirectory: true })
    if (result.canceled) return []
    const files = result.assets.map(asset => ({ asset, file: new File(asset.uri) }))
    if (files.reduce((size, { file }) => size + file.size, 0) > maximum) {
      for (const {file} of files) if (file.exists) file.delete()
      throw new Error(attachmentLimitMessage)
    }
    return files.map(({asset, file}) => ({file, filename: asset.name, release: () => {if (file.exists) file.delete()}}))
  },
}
