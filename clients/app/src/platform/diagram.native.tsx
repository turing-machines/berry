import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {ScrollView, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {WebView} from 'react-native-webview'
import {diagramDocument} from '../diagram.ts'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'
import {setStringAsync} from './clipboard.ts'
import {Dialog} from './dialog'
import {randomUUID} from 'expo-crypto'
import {scriptValue} from '../../../../utils/html.ts'

function Preview({source, dismiss}: {source: string; dismiss?: () => void}) {
  const {theme, color} = useStyle(), [html, setHTML] = useState(''), [height, setHeight] = useState(280), [error, setError] = useState('')
  const channel=useMemo(randomUUID,[source]),frame=useRef<WebView>(null)
  const appearance=useRef({theme,color});appearance.current={theme,color}
  const present=useCallback(()=>frame.current?.injectJavaScript(`window.dispatchEvent(new CustomEvent('berry-diagram-appearance',{detail:${scriptValue({protocol:'berry.diagram.appearance/1',channel,dark:theme==='dark',color})}}));true;`),[theme,color,channel])
  useEffect(() => {
    let active = true
    setHTML(''); setError('')
    void import('../generated/diagram-runtime.ts').then(({default: code}) => {
      const {theme,color}=appearance.current
      const value = diagramDocument(source, theme === 'dark', channel, color, {code})
      if (active) setHTML(value)
    }).catch(() => {if (active) setError('This diagram cannot be previewed. Its complete source is available.')})
    return () => {active = false}
  }, [source,channel])
  useEffect(present,[present])
  if (error) return <Text accessibilityRole="alert">{error}</Text>
  return html ? <WebView key={channel} ref={frame} originWhitelist={['*']} source={{html}} onLoadEnd={present} style={{height}} javaScriptEnabled domStorageEnabled={false}
    allowFileAccess={false} allowUniversalAccessFromFileURLs={false} mixedContentMode="never" setSupportMultipleWindows={false}
    onShouldStartLoadWithRequest={request => request.url === 'about:blank' || request.url === 'about:srcdoc'}
    onMessage={event => {try {
      const value = JSON.parse(event.nativeEvent.data)
      if (value.channel === channel && value.status === 'dismiss') {dismiss?.(); return}
      if (value.channel === channel && (value.status === 'ready' || value.status === 'error') && Number.isFinite(value.height)) setHeight(Math.max(160, Math.min(560, value.height)))
    } catch { /* Ignore messages outside the rendering protocol. */ }}}
    onError={() => setError('This diagram cannot be previewed. Its complete source is available.')} /> : <Text>Drawing diagram…</Text>
}

export function Diagram({source, complete}: {source: string; complete: boolean}) {
  const {color, radius, scaled, font} = useStyle(), [showSource, setShowSource] = useState(false), [expanded, setExpanded] = useState(false), [message, setMessage] = useState('')
  return <View style={{borderWidth: 1, borderColor: color.border, borderRadius: radius(12), overflow: 'hidden', marginVertical: scaled(12)}}>
    <View style={{flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingHorizontal: scaled(8)}}>
      <Text style={{flex: 1, color: color.secondary}}>{message || 'Diagram'}</Text>
      <Button label={showSource ? 'Diagram' : 'Source'} onPress={() => setShowSource(!showSource)} />
      <Button label="Copy diagram source" compact icon="copy" onPress={() => {void setStringAsync(source).then(ok => setMessage(ok ? 'Copied' : 'Could not copy')).catch(() => setMessage('Could not copy'))}} />
      {complete && <Button label="Expand diagram" compact icon="maximize" onPress={() => setExpanded(true)} />}
    </View>
    {showSource || !complete ? <ScrollView horizontal contentContainerStyle={{padding: scaled(14)}}><Text selectable style={{fontFamily: font.mono, color: color.ink}}>{source}</Text></ScrollView> : <Preview source={source} />}
    {!complete && <Text style={{padding: scaled(14), color: color.secondary}}>The diagram will appear when the answer is complete.</Text>}
    {expanded && <Dialog title="Diagram" wide close={() => setExpanded(false)}><Preview source={source} dismiss={() => setExpanded(false)} /></Dialog>}
  </View>
}
