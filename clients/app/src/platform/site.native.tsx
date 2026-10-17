import {useEffect, useMemo, useRef, useState} from 'react'
import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {WebView} from 'react-native-webview'
import {randomUUID} from 'expo-crypto'
import type {SiteViewProps} from './contracts.ts'
import {uiHeight, useOpenedReferences, useUIAppearance} from '../ui-appearance.ts'
import {nativeDocument} from './native-document.ts'
import {scriptValue} from '../../../../utils/html.ts'
import {formats} from './site-support.native.ts'
import {formatUnavailable} from '../presentation.ts'

const origin = 'https://berry-native.invalid'

export function SiteView({url, name, format, inline=false, onResize, onReady, inert=false, bridge}: SiteViewProps) {
  const nonce = useMemo(randomUUID, [url])
  const document = useMemo(() => nativeDocument(url, nonce), [url, nonce])
  const frame = useRef<WebView>(null), alive = useRef<string | undefined>(nonce)
  const [error, setError] = useState('')
  const appearance = useUIAppearance(inline), opened = useOpenedReferences()
  const dispatch = (value: unknown) => frame.current?.injectJavaScript(`window.dispatchEvent(new CustomEvent('berry-native',{detail:${scriptValue(value)}}));true;`)
  const present = () => dispatch({nonce, type: 'appearance', appearance, inert, opened})
  useEffect(() => {alive.current = nonce; setError(''); return () => {alive.current = undefined}}, [nonce])
  useEffect(present, [appearance, nonce, inert, opened])
  const unsupported = format === undefined ? undefined : formatUnavailable(format, formats)
  if (unsupported) return <Text accessibilityRole="alert">{unsupported}</Text>
  return <View style={{flex: 1}} pointerEvents={inert ? 'none' : 'auto'} accessibilityElementsHidden={inert} importantForAccessibility={inert ? 'no-hide-descendants' : 'auto'}>
    {!!error && <Text accessibilityRole="alert">{error}</Text>}
    <WebView key={nonce} ref={frame} accessibilityLabel={name} source={{html: document, baseUrl: origin + '/'}}
      originWhitelist={['https://*', 'http://*', 'about:blank']} javaScriptEnabled
      allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
      setSupportMultipleWindows javaScriptCanOpenWindowsAutomatically={false} sharedCookiesEnabled={false}
      onOpenWindow={() => setError('Open external destinations outside this interface.')}
      onShouldStartLoadWithRequest={request => request.isTopFrame
        ? request.url === origin + '/' || request.url === 'about:blank'
        : ['http:', 'https:', 'about:'].includes(new URL(request.url).protocol)}
      onLoadEnd={()=>{present();if(!onResize)onReady?.()}} onError={event => setError(event.nativeEvent.description)}
      onMessage={event => {
        if (alive.current !== nonce || ![origin + '/', 'about:blank'].includes(event.nativeEvent.url) || event.nativeEvent.data.length > 1_048_576) return
        let value: {nonce?: unknown; type?: unknown; id?: unknown; command?: unknown; height?: unknown}
        try {value = JSON.parse(event.nativeEvent.data)} catch {return}
        if (!value || value.nonce !== nonce) return
        if (value.type === 'resize' && typeof value.height === 'number' && Number.isFinite(value.height)) {onResize?.(uiHeight(value.height));onReady?.(); return}
        if (value.type !== 'command' || !Number.isSafeInteger(value.id)) return
        const respond = (response: unknown) => {if (alive.current === nonce) dispatch({nonce, id: value.id, response})}
        if (!bridge) {respond({error: 'This interface has no action bridge'}); return}
        void bridge(value.command).then(result => respond({result}), error => respond({error: error instanceof Error ? error.message : 'UI delivery is unconfirmed'}))
      }} />
  </View>
}
