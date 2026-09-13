# Berry Glass

One Expo/React Native application supplies Web, Desktop, Android and iOS. Mobile
and Web use the same account and cloud machine. Desktop owns its separate local
machine and files. An account plan funds inference across these machines.

## Android preview

From `berry/`, with Node 24, JDK 17 and the Android SDK installed:

```sh
npm ci
npm --prefix clients/app ci
npm run mobile:android
```

The script runs Expo prebuild and a release bundle build. Set `ANDROID_HOME` to
your SDK and `JAVA_HOME` to your JDK if they are not discoverable locally. Gradle
prints progress and installs required SDK build tools under the configured SDK.
The APK includes arm64 phones and x86_64 emulators, and runs without Metro.

Output: `clients/app/build/android/Berry-Android-preview.apk`. When `C:\Berry`
exists, the build also copies the APK there (including from WSL). Transfer it to
an Android phone and allow installation from that file source, or use
`adb install -r clients/app/build/android/Berry-Android-preview.apk`.

Preview connects to `https://app.stage.strawberry.ai`, uses package
`ai.strawberry.berry.preview`, and is signed with the generated development key.
It is for testing, not Play Store distribution. Keep the local generated key to
update an installed preview; a different CI key requires uninstalling that preview.
Uninstalling removes local login state, not the cloud machine or its files.

## iOS and store builds

On macOS with Xcode 26.6 selected (matching CI and Expo SDK 57's build image),
`npm run mobile:ios` produces a release simulator app under
`clients/app/build/ios/Build/Products/Release-iphonesimulator`. CI builds both the
Android APK and iOS simulator archive and reuses matching unexpired artifacts.
Changed shared code rebuilds both; unchanged runtime/Desktop artifacts stay reusable.

For signed store builds, configure an Expo EAS project and the respective Apple
Developer / Google Play credentials, then from `clients/app` run:

```sh
npx --yes eas-cli@24.3.0 build --profile production --platform all
```

The production profile uses `ai.strawberry.berry`, the `berry` callback scheme
and `https://app.strawberry.ai`. Preview uses `berry-stage`. EAS owns remote build
numbers and signing credentials. Store submission remains a separate release action.
The `simulator` EAS profile also builds iOS without a physical device signature.

## Platform boundaries

`client-environment.native.ts` adapts authenticated HTTP, WebSocket, secure session
storage and file sharing. Vendor Better Auth Expo code owns OAuth and cookie
persistence. Sessions are forwarded only to the configured account origin.
Native `.native` components supply touch browser viewing and rich content;
interactive screens reuse the Web screen sandbox in a trusted embedded container.
No Node runtime, MCP process or user workspace executes on the phone.

Verify sign-in, restart with retained login, sign-out, plan/profile, sending a
message, inline images, file sharing, browser taps/scrolling, generated screens,
dark/light themes and background/foreground recovery on a real phone before release.
