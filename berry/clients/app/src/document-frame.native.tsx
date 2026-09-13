import { WebView } from "react-native-webview"
import type { DocumentFrameProps } from "./document-frame"

export function DocumentFrame({ html, title }: DocumentFrameProps) {
  return <WebView source={{ html }} accessibilityLabel={title} style={{ flex: 1, width: "100%" }}
    originWhitelist={["about:blank"]} onShouldStartLoadWithRequest={request => request.url === "about:blank"}
    allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
    mixedContentMode="never" setSupportMultipleWindows={false} />
}
