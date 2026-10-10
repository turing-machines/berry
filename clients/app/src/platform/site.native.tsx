import {useEffect, useMemo, useRef, useState} from 'react'
import {Text, View} from 'react-native'
import {WebView} from 'react-native-webview'
import {randomUUID} from 'expo-crypto'
import type {Json} from '../../../../machine/memory/value.ts'
import {uiHeight, useUIAppearance} from '../ui-appearance.ts'
import {nativeDocument} from './native-document.ts'
import {scriptValue} from '../../../../utils/html.ts'
import {formats} from './site-support.native.ts'
import {formatUnavailable} from '../presentation.ts'

const origin = 'https://berry-native.invalid'

export function SiteView({url, name, format, inline=false, onResize, bridge}: {
  url: string; name: string; format?: string | undefined; inline?: boolean; initial?: Json | undefined;
  onResize?: ((height: number) => void) | undefined; bridge?: ((command: unknown) => Promise<Json>) | undefined
}) {
  const nonce = useMemo(randomUUID, [url])
  const document = useMemo(() => nativeDocument(url, nonce), [url, nonce])
  const frame = useRef<WebView>(null), alive = useRef<string | undefined>(nonce)
  const [error, setError] = useState('')
  const appearance = useUIAppearance(inline)
  const dispatch = (value: unknown) => frame.current?.injectJavaScript(`window.dispatchEvent(new CustomEvent('berry-native',{detail:${scriptValue(value)}}));true;`)
  const present = () => dispatch({nonce, type: 'appearance', appearance})
  useEffect(() => {alive.current = nonce; setError(''); return () => {alive.current = undefined}}, [nonce])
  useEffect(present, [appearance, nonce])
  const unsupported = format === undefined ? undefined : formatUnavailable(format, formats)
  if (unsupported) return <Text accessibilityRole="alert">{unsupported}</Text>
  return <View style={{flex: 1}}>
    {!!error && <Text accessibilityRole="alert">{error}</Text>}
    <WebView key={nonce} ref={frame} accessibilityLabel={name} source={{html: document, baseUrl: origin + '/'}}
      originWhitelist={['https://*', 'http://*', 'about:blank']} javaScriptEnabled
      allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
      setSupportMultipleWindows javaScriptCanOpenWindowsAutomatically={false} sharedCookiesEnabled={false}
      onOpenWindow={() => setError('Open external destinations outside this interface.')}
      onShouldStartLoadWithRequest={request => request.isTopFrame
        ? request.url === origin + '/' || request.url === 'about:blank'
        : ['http:', 'https:', 'about:'].includes(new URL(request.url).protocol)}
      onLoadEnd={present} onError={event => setError(event.nativeEvent.description)}
      onMessage={event => {
        if (alive.current !== nonce || ![origin + '/', 'about:blank'].includes(event.nativeEvent.url) || event.nativeEvent.data.length > 1_048_576) return
        let value: {nonce?: unknown; type?: unknown; id?: unknown; command?: unknown; height?: unknown}
        try {value = JSON.parse(event.nativeEvent.data)} catch {return}
        if (!value || value.nonce !== nonce) return
        if (value.type === 'resize' && typeof value.height === 'number' && Number.isFinite(value.height)) {onResize?.(uiHeight(value.height)); return}
        if (value.type !== 'command' || !Number.isSafeInteger(value.id)) return
        const respond = (response: unknown) => {if (alive.current === nonce) dispatch({nonce, id: value.id, response})}
        if (!bridge) {respond({error: 'This interface has no action bridge'}); return}
        void bridge(value.command).then(result => respond({result}), error => respond({error: error instanceof Error ? error.message : 'UI delivery is unconfirmed'}))
      }} />
  </View>
}
