import { type ReactElement } from "react"
import { Text } from "react-native"
import WebView from "react-native-webview"

import { readPageEvent, readPageFault } from "./page-event.ts"
import { allowsNavigation, bridgeScript, spokenByScreen } from "./screen-frame.ts"

/**
 * The native host for the same screens the web lane runs. The browser's
 * media elements are not here — audio and video fall back to the plain
 * file card — but a SCREEN is not a document: it is the thing this machine
 * exists to draw, so it gets a real frame.
 *
 * Every law it runs under is decided in `screen-frame.ts` and witnessed
 * from the root suite: what it may reach, what it may do, and how it
 * speaks back. This file is the frame those laws hang on and nothing else.
 */
export const DomVideo = (): ReactElement | null => null
export const DomAudio = (): ReactElement | null => null
export const DomFrame = (): ReactElement | null => null

export const DomScreen = ({
  src,
  title,
  onEvent,
  onFault,
  style,
}: {
  src: string
  title: string
  onEvent?: (event: unknown) => void
  onFault?: (fault: unknown) => void
  style?: object
}): ReactElement | null => {
  if (typeof src !== "string" || src === "") return <Text>{title}</Text>
  return (
    <WebView
      source={{ uri: src }}
      // The bridge rides in BEFORE the page's own bytes, so a screen
      // written for the web lane runs here unchanged. What it MAY do
      // arrived with the bytes: the door's own content policy.
      injectedJavaScriptBeforeContentLoaded={bridgeScript()}
      // A screen may reach what this machine served it and nowhere else.
      originWhitelist={["*"]}
      onShouldStartLoadWithRequest={(request) => allowsNavigation(src, request.url)}
      setSupportMultipleWindows={false}
      allowFileAccess={false}
      allowUniversalAccessFromFileURLs={false}
      javaScriptEnabled
      domStorageEnabled={false}
      onMessage={(message) => {
        const spoken = spokenByScreen(message.nativeEvent.data)
        const act = readPageEvent(spoken)
        if (act !== undefined) return void onEvent?.(act)
        const failed = readPageFault(spoken)
        if (failed !== undefined) onFault?.(failed)
      }}
      style={style as never}
    />
  )
}

export const isWeb = false
