import { WebView } from "react-native-webview"
import { parseJson } from "../../../utils/parse-json.cjs"
import type { DocumentFrameProps } from "./document-frame"

export function DocumentFrame({ html, title, onMessage }: DocumentFrameProps) {
  return <WebView source={{ html }} accessibilityLabel={title} style={{ flex: 1, width: "100%", backgroundColor: "transparent" }}
    originWhitelist={["about:blank"]} onShouldStartLoadWithRequest={request => request.url === "about:blank"}
    allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
    mixedContentMode="never" setSupportMultipleWindows={false}
    {...(onMessage === undefined ? {} : { onMessage: (event: { nativeEvent: { data: string } }) => { try { onMessage(parseJson(event.nativeEvent.data, { repair: false })) } catch { /* a document that speaks no JSON says nothing */ } } })} />
}
