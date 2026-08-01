import { useEffect } from 'react'
import { Linking } from 'react-native'

import type { Block } from './machine'
import { http } from './net'

/** Native fallback: the OS owns playback until a native viewer lands. */
export default function Viewer({ block, onClose }: { block: Block; onClose: () => void }) {
  useEffect(() => {
    Linking.openURL(`${http()}/blob/${block.hash}`)
    onClose()
  }, [block.hash])
  return null
}
