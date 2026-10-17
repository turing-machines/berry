import {Image, Pressable, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio'
import { useVideoPlayer, VideoView } from 'expo-video'
import { MediaType } from '../../../../utils/media-type.ts'
import type {MediaSource} from './contracts.ts'
import { useStyle } from '../ui/style.tsx'

function Video({ uri, thumbnail }: { uri: string; thumbnail: boolean }) {
  const player = useVideoPlayer(uri, player => { player.muted = thumbnail })
  return <VideoView player={player} nativeControls={!thumbnail} contentFit={thumbnail ? 'cover' : 'contain'} style={{ width: '100%', height: '100%' }} />
}
function Audio({ uri }: { uri: string }) {
  const player = useAudioPlayer(uri), status = useAudioPlayerStatus(player)
  const { color, scaled, radius } = useStyle()
  return <Pressable accessibilityRole="button" accessibilityLabel={status.playing ? 'Pause audio' : 'Play audio'}
    onPress={() => status.playing ? player.pause() : player.play()} style={{ padding: scaled(18), backgroundColor: color.fill, borderRadius: radius(12) }}>
    <Text style={{ color: color.ink }}>{status.playing ? 'Pause' : 'Play'} · {Math.floor(status.currentTime)} / {Math.floor(status.duration)} s</Text>
  </Pressable>
}
export function Media({ part, thumbnail = false }: { part: MediaSource['part']; thumbnail?: boolean }) {
  const mime = new MediaType(part.mediaType)
  const uri = 'raw' in part ? mime.dataURL(part.raw) : part.url
  const { color, scaled } = useStyle()
  if (mime.type === 'image') return <Image accessibilityLabel={part.filename ?? 'Image'} source={{uri}} resizeMode="contain" style={{width: '100%', height: '100%'}} />
  if (mime.type === 'video') return <Video uri={uri} thumbnail={thumbnail} />
  if (mime.type === 'audio') return <Audio uri={uri} />
  return <View style={{ padding: scaled(24) }}><Text style={{ color: color.ink }}>Use Download file to open this document with another application.</Text></View>
}
