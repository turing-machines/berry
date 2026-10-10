import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {ScrollView, Text, View} from 'react-native'
import {WebView} from 'react-native-webview'
import {diagramDocument} from '../diagram.ts'
import {useTheme} from '../theme.tsx'
import {Button} from '../components/button.tsx'
import {setStringAsync} from './clipboard.ts'
import {Dialog} from './dialog'
import {randomUUID} from 'expo-crypto'
import {scriptValue} from '../../../../utils/html.ts'

function Preview({source, dismiss}: {source: string; dismiss?: () => void}) {
  const {scheme, color} = useTheme(), [html, setHTML] = useState(''), [height, setHeight] = useState(280), [error, setError] = useState('')
  const channel=useMemo(randomUUID,[source]),frame=useRef<WebView>(null)
  const appearance=useRef({scheme,color});appearance.current={scheme,color}
  const present=useCallback(()=>frame.current?.injectJavaScript(`window.dispatchEvent(new CustomEvent('berry-diagram-appearance',{detail:${scriptValue({protocol:'berry.diagram.appearance/1',channel,dark:scheme==='dark',color})}}));true;`),[scheme,color,channel])
  useEffect(() => {
    let active = true
    setHTML(''); setError('')
    void import('../generated/diagram-runtime.ts').then(({default: code}) => {
      const {scheme,color}=appearance.current
      const value = diagramDocument(source, scheme === 'dark', channel, color, {code})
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
  const {color} = useTheme(), [showSource, setShowSource] = useState(false), [expanded, setExpanded] = useState(false), [message, setMessage] = useState('')
  return <View style={{borderWidth: 1, borderColor: color.border, borderRadius: 12, overflow: 'hidden', marginVertical: 12}}>
    <View style={{flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingHorizontal: 8}}>
      <Text style={{flex: 1, color: color.secondary}}>{message || 'Diagram'}</Text>
      <Button label={showSource ? 'Diagram' : 'Source'} onPress={() => setShowSource(!showSource)} />
      <Button label="Copy diagram source" compact icon="copy-outline" onPress={() => {void setStringAsync(source).then(ok => setMessage(ok ? 'Copied' : 'Could not copy')).catch(() => setMessage('Could not copy'))}} />
      {complete && <Button label="Expand diagram" compact icon="expand-outline" onPress={() => setExpanded(true)} />}
    </View>
    {showSource || !complete ? <ScrollView horizontal contentContainerStyle={{padding: 14}}><Text selectable style={{fontFamily: 'monospace', color: color.ink}}>{source}</Text></ScrollView> : <Preview source={source} />}
    {!complete && <Text style={{padding: 14, color: color.secondary}}>The diagram will appear when its code block is complete.</Text>}
    {expanded && <Dialog title="Diagram" wide close={() => setExpanded(false)}><Preview source={source} dismiss={() => setExpanded(false)} /></Dialog>}
  </View>
}
