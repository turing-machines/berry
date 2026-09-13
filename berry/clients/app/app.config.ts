import type { ConfigContext, ExpoConfig } from "expo/config"

export default ({ config }: ConfigContext): ExpoConfig => {
  const production = process.env.BERRY_MOBILE_CHANNEL === "production"
  const cloudOrigin = process.env.EXPO_PUBLIC_BERRY_ORIGIN ?? (production ? "https://app.strawberry.ai" : "https://app.stage.strawberry.ai")
  const url = new URL(cloudOrigin)
  if (url.protocol !== "https:" || url.origin !== cloudOrigin) throw new Error("Mobile builds require an HTTPS Berry origin")
  const appScheme = production ? "berry" : "berry-stage"
  const identifier = production ? "ai.strawberry.berry" : "ai.strawberry.berry.preview"
  return {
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
    extra: { ...config.extra, cloudOrigin, appScheme, ...(process.env.EAS_PROJECT_ID ? { eas: { projectId: process.env.EAS_PROJECT_ID } } : {}) },
  }
}
