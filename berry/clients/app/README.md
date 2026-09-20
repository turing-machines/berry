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

### Connection settings

A preview's sign-in screen has a gear in its corner: the connection settings, where the phone chooses between the
build's Cloud and a dev Cloud at `http://127.0.0.1:8788`. The choice is kept on the phone, restarts the app, and each
Cloud keeps its own sign-in. The dev Cloud is `npm run dev` on the developer's computer, landed on the phone's loopback
over USB:

```sh
adb reverse tcp:8788 tcp:8788
```

`npm run dev` holds that road by itself: `scripts/phone-link.ts` starts beside the Cloud, finds the adb that sees this
computer's USB (the Windows one under WSL; `BERRY_ADB` names another), restores the road after every replug, brings an
offline phone back, and restarts an adb that stopped answering. `npm run mobile:link` runs it alone, and
`npm run mobile:phone` builds the preview, installs it on every phone adb holds and opens it.

The cable is needed once. The link opens adb on the plugged phone's network port and connects to it at its Wi-Fi
address, which it remembers in `logs/phone-link.json`: with the cable out the same roads hold over Wi-Fi while phone
and computer share a network, and installs and the log follow. A restart of the phone closes that port, and one more
plug opens it again; `BERRY_PHONE_WIFI=off` keeps the link to the cable. With both transports up, `adb` wants
`-s <serial>` or `-s <address>:5555`.

Calls and recordings carry their sound over WebRTC, whose UDP does not travel a TCP road, so the development stack
runs a TURN relay of its own on the loopback two ports above the Cloud (8790, `cloud/scripts/dev-relay.ts`, coturn over
TCP with the deployment's per-negotiation credentials), and the link holds that port as the phone's second road.

### Logs

Nothing a developer's stack says is lost, whoever reads the terminal. `logs/` at the repository root (`BERRY_DEV_LOGS`
names another place) keeps, each rotated at 32 MB with three generations:

- `cloud.log`: everything `npm run dev` prints, under its time, the build and the phone link included.
- `phone.log`: everything Android logged under the preview's uid: its JavaScript console, its web views, its crashes
  with their component stacks. The link widens the phone's log ring to 16 MB and resumes from the last line kept, so a
  replug or a restart of the stack leaves no hole.

Desktop keeps its own beside its other state, `logs/desktop.log` under the installation's user data
(`%APPDATA%/berry-desktop` on Windows): the shell's failures, Glass's console, and every process that went away.

The preview admits plain HTTP on the phone's loopback and nowhere else (`app.config.ts`, `withLoopbackCleartext`). A
store build knows one Cloud and shows no gear.

### Push notifications

A reply that lands while the app is not running reaches the phone as a push. The road is Expo's push service over the
system's own (FCM on Android): the phone registers its Expo push token with the Cloud for the signed-in account while
"Tell me when Berry replies while I'm away" is on, the Cloud's hosted machine tells the Cloud of a reply nobody was
looking at, and the Cloud sends it (`cloud/docs/services.md`, Push). A build has push when two variables are set at
build time, and builds without it, exactly as before, when they are not:

- `BERRY_GOOGLE_SERVICES_FILE`: the path of the Firebase project's `google-services.json`. The file names its owner's
  project, so it never stands in this tree; `clients/app/google-services.json` is the conventional place and is ignored
  by git. The Firebase project must hold an Android app for the package being built (`ai.strawberry.berry.preview` for
  a preview, `ai.strawberry.berry` for production); a file without it fails the build with a sentence that says so.
- `EAS_PROJECT_ID`: the Expo project whose push service carries the notices. The FCM V1 service-account key of the same
  Firebase project is uploaded to that Expo project for the same package (`eas credentials`, or expo.dev: Credentials,
  Android, the application identifier, FCM V1 service account key); the Cloud itself holds no push credential.

```sh
BERRY_GOOGLE_SERVICES_FILE=clients/app/google-services.json EAS_PROJECT_ID=<id> npm run mobile:phone
```

`phone.log` says what happened under `push:` — the token registered (by its last characters, never whole), a build
without the push service, leave refused, or a Cloud that offers no push. For a store build the same two are EAS
environment variables of the production profile, the first as a file secret.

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
