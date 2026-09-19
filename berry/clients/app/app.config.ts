import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { ConfigContext, ExpoConfig } from "expo/config"
import { AndroidConfig, withAndroidManifest, withDangerousMod, type ConfigPlugin } from "expo/config-plugins"

/** The Cloud a developer runs on their computer, landed on the phone's own loopback by `adb reverse`. A preview offers
 * it in its connection settings; a store build knows one Cloud. */
const DEV_CLOUD_ORIGIN = "http://127.0.0.1:8788"

const security = (body: string): string => `<?xml version="1.0" encoding="utf-8"?>\n<network-security-config>\n${body}\n</network-security-config>\n`
/** Android refuses plain HTTP to every host; a preview admits it on the phone's loopback and nowhere else. A debug
 * build keeps the cleartext road its bundler is served over. */
const withLoopbackCleartext: ConfigPlugin = config => withAndroidManifest(withDangerousMod(config, ["android", held => {
  const loopback = security(`  <domain-config cleartextTrafficPermitted="true">\n    <domain includeSubdomains="false">127.0.0.1</domain>\n    <domain includeSubdomains="false">localhost</domain>\n  </domain-config>`)
  for (const [variant, body] of [["main", loopback], ["debug", security(`  <base-config cleartextTrafficPermitted="true" />`)]] as const) {
    const directory = join(held.modRequest.platformProjectRoot, "app/src", variant, "res/xml")
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, "network_security_config.xml"), body)
  }
  return held
}]), held => {
  AndroidConfig.Manifest.getMainApplicationOrThrow(held.modResults).$["android:networkSecurityConfig"] = "@xml/network_security_config"
  return held
})

export default ({ config }: ConfigContext): ExpoConfig => {
  const production = process.env.BERRY_MOBILE_CHANNEL === "production"
  const cloudOrigin = process.env.EXPO_PUBLIC_BERRY_ORIGIN ?? (production ? "https://app.strawberry.ai" : "https://app.stage.strawberry.ai")
  const url = new URL(cloudOrigin)
  if (url.protocol !== "https:" || url.origin !== cloudOrigin) throw new Error("Mobile builds require an HTTPS Berry origin")
  const appScheme = production ? "berry" : "berry-stage"
  const identifier = production ? "ai.strawberry.berry" : "ai.strawberry.berry.preview"
  const expo: ExpoConfig = {
    ...config,
    name: production ? "Berry" : "Berry Preview",
    slug: "berry",
    version: "0.1.0",
    scheme: appScheme,
    orientation: "default",
    userInterfaceStyle: "automatic",
    icon: "./assets/strawberry.png",
    plugins: [...(config.plugins ?? []), ["expo-audio", { microphonePermission: "Allow Berry to use your microphone during voice calls.", recordAudioAndroid: true, enableBackgroundPlayback: false }], "expo-video",
      ["@config-plugins/react-native-webrtc", { microphonePermission: "Allow Berry to use your microphone during voice calls.", cameraPermission: false }]],
    ios: { ...config.ios, bundleIdentifier: identifier, supportsTablet: true, infoPlist: { ITSAppUsesNonExemptEncryption: false } },
    android: { ...config.android, package: identifier, versionCode: 1, softwareKeyboardLayoutMode: "resize",
      blockedPermissions: ["android.permission.CAMERA", "android.permission.SYSTEM_ALERT_WINDOW"],
      adaptiveIcon: { foregroundImage: "./assets/strawberry.png", backgroundColor: "#18181b" } },
    extra: { ...config.extra, cloudOrigin, appScheme, ...(production ? {} : { devCloudOrigin: DEV_CLOUD_ORIGIN }), ...(process.env.EAS_PROJECT_ID ? { eas: { projectId: process.env.EAS_PROJECT_ID } } : {}) },
  }
  return production ? expo : withLoopbackCleartext(expo)
}
