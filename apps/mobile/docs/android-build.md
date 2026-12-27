# Android Development & Build Guide

This document covers three separate workflows:

1. Daily Android real-device development
2. Local APK packaging and installation
3. Store-ready Android App Bundle packaging for Google Play

If this is a fresh machine, read `docs/android-onboarding.md` first.

Do not treat them as the same thing:

- Daily development should use the installed `debug` app + Metro.
- APK packaging is only for first install, native changes, or distribution verification.
- Google Play closed testing requires a release-signed `.aab`, not a debug-signed APK.

## Photo and media permissions

Clawket uses the system Photo Picker for chat attachments, QR import, avatars and wallpaper. Android does not enumerate recent library photos; the Add sheet strip remains iOS-only. The owner approved removing broad Android media reads on 2026-10-07 after Play blocked submission.

- `app.json` blocks `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `READ_MEDIA_AUDIO`, `READ_MEDIA_VISUAL_USER_SELECTED` and `READ_EXTERNAL_STORAGE`, and explicitly sets `expo-media-library.granularPermissions` to `[]`. Removing only `android.permissions` entries is insufficient because config plugins and dependency manifests can add permissions back.
- Photo, poster, bundled-image and Node `media.save` writes share `src/services/photo-library-permissions.ts`. Android API 33+ writes app-created media without a permission prompt. API 24–32 requests only Expo's legacy write access; its dependency manifest bounds `WRITE_EXTERNAL_STORAGE` to API 32. iOS requests add-only photo access. Camera and microphone permissions remain independent.
- Android Node handshakes omit `photos.latest` and the `photos` namespace even when a saved toggle is enabled. A stale invoke returns `UNSUPPORTED_FEATURE` before any library access. Do not substitute a picker for “latest photos” under the same command. The user can select photos in chat; iOS retains the original Node operation. Other Node operations and OpenClaw/Hermes attachment delivery retain their existing contracts.

`npm run check:app-config` checks the source permission policy with corrupted-input regressions and runs in CI. Before an authorized Play upload, inspect the **merged manifest of the actual candidate AAB**, not only the source config, for all five blocked reads and the legacy write SDK bound. Check every active Play track for affected bundles. Permission removal requires a native rebuild; a JavaScript update or Console declaration edit cannot remove permissions from an existing binary.

Device acceptance covers multiple or cancelled photo picks, QR import, cropped avatars, wallpaper, camera capture, incoming shares, all image/poster saves, both OpenClaw/Hermes image sends, and Android Node command advertisement/rejection. Cover denied photo read access on Android 13+ and legacy write refusal on an older Android device when available; preserve iOS recent-photo access and add-only saves. Local tests/builds do not establish Play approval or physical acceptance.

## Environment Setup

```bash
# JDK 17
brew install --cask zulu@17
# JAVA_HOME=$(/usr/libexec/java_home -v 17)

# Android SDK command line tools
brew install --cask android-commandlinetools
# ANDROID_HOME=/opt/homebrew/share/android-commandlinetools

# SDK components
sdkmanager --install "platform-tools" "platforms;android-36" "build-tools;36.0.0"
```

## Shell Environment (`~/.zshrc`)

```bash
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export PATH="$ANDROID_HOME/platform-tools:$PATH"
export JAVA_HOME=$(/usr/libexec/java_home -v 17)
```

Reload shell after editing:

```bash
source ~/.zshrc
```

## Development Workflow

### Recommended Daily Flow

For Android real-device development, the normal loop is:

1. Install the `debug` app once on the phone
2. Run the Android dev script
3. Open the already-installed app manually on the phone
4. Edit code and rely on hot reload

Command:

```bash
npm run dev:android
```

What this script does:

- installs root dependencies
- configures `adb reverse` for `tcp:8081` -> Metro
- starts Expo Metro on port `8081`

### What Hot Reloads

These changes update without rebuilding the APK:

- React Native `JS/TS` code under `src/`

### What Requires Rebuild/Reinstall

These changes require rebuilding and reinstalling the Android app:

- new native dependency
- changes under `android/`
- Expo config/plugin changes that affect native code
- permission / manifest / package / native module changes

In those cases, rebuild the `debug` app:

```bash
npx expo run:android
```

Or use Gradle directly:

```bash
cd android
ANDROID_HOME=/opt/homebrew/share/android-commandlinetools \
JAVA_HOME=$(/usr/libexec/java_home -v 17) \
./gradlew app:assembleDebug -x lint -x test --configure-on-demand --build-cache
```

Artifact:

```text
android/app/build/outputs/apk/debug/app-debug.apk
```

### First-Time Device Setup

Make sure:

- Developer options are enabled on the phone
- USB debugging is enabled
- the device is visible in `adb devices`

Check:

```bash
adb devices
```

If the phone is not listed, fix that before starting Metro.

## Packaging Workflow

Use packaging only when needed:

- first install to a device
- validating production-like behavior
- generating an APK to share manually
- generating a signed `.aab` for Google Play

### Debug APK

```bash
cd android
ANDROID_HOME=/opt/homebrew/share/android-commandlinetools \
JAVA_HOME=$(/usr/libexec/java_home -v 17) \
./gradlew app:assembleDebug -x lint -x test --configure-on-demand --build-cache
```

Artifact:

```text
android/app/build/outputs/apk/debug/app-debug.apk
```

Recommended use:

- first install for development
- reinstall after native changes

### Release APK

```bash
cd android
ANDROID_HOME=/opt/homebrew/share/android-commandlinetools \
JAVA_HOME=$(/usr/libexec/java_home -v 17) \
./gradlew app:assembleRelease -x lint -x test --configure-on-demand --build-cache \
-PreactNativeArchitectures=arm64-v8a
```

Artifact:

```text
android/app/build/outputs/apk/release/app-release.apk
```

`-PreactNativeArchitectures=arm64-v8a` builds only arm64. This keeps APK size lower.  
Remove it to include `armeabi-v7a` for older devices, at the cost of a larger APK.

If you need to upload a replacement build to Google Play and the previous `versionCode` is already used, rebuild with a higher override. For 3.1.2, the computed code 30102 is already used by the uploaded 3.1.1 build; recheck Play's highest uploaded code and use at least 30103:

```bash
EXPO_ANDROID_VERSION_CODE=30103 npm run build:android:aab
```

### Local QA package

`-Pclawket.qa=true` (or `CLAWKET_ANDROID_QA=1`) builds `com.p697.clawket.qa`, labeled "Clawket QA", so it installs beside the store app on a personal phone. The Kotlin namespace and everything else stay the same; `plugins/with-android-qa-variant.js` generates the switch. Combine it with local debug signing:

```bash
cd android
./gradlew app:assembleRelease -x lint -x test --build-cache -PreactNativeArchitectures=arm64-v8a \
  -Pclawket.allowDebugReleaseSigning=true -Pclawket.qa=true
adb install -r app/build/outputs/apk/release/app-release.apk
```

A QA package is a local development build: Google Play billing and verified App Links do not apply to it, and it is never uploaded. Samsung phones may ask Google Play Protect to scan every `adb install`; someone has to answer that prompt on the phone.

### R8 code shrinking

Release builds run R8 (2026-12-08). Google Play's Android vitals flagged the 3.2.0 bundle for unoptimized DEX: about 2% of the code was obfuscated, against a 25% threshold. The deadline is February 2027.

- `app.json` sets `expo-build-properties` `android.enableMinifyInReleaseBuilds: true`; prebuild writes it into `gradle.properties`, and the generated `build.gradle` turns on `minifyEnabled` for release only. Debug builds are unchanged.
- `android.enableShrinkResourcesInReleaseBuilds` stays explicitly `false`. React Native ships JS images as drawables and loads them by name, which the resource shrinker cannot see. Turn it on only after a device check of every bundled image.
- Library AARs bring their own keep rules (React Native, Expo modules, RevenueCat, Reanimated, Worklets, SVG, notifications, enriched Markdown). `extraProguardRules` adds only reflection lookups those rules miss: ML Kit's `BarcodeScanning` class (expo-camera checks for it by name before QR scanning), the cropper activity members expo-image-picker reads, and React Native's `JSPointerDispatcher.handleMotionEvent` (keyboard-controller overlays). `npm run check:app-config` fails if minify, the resource-shrinking decision or any of these rules is dropped.
- New native dependency: search its Android sources for `Class.forName`, `getDeclaredField`, `getDeclaredMethod` or `getMethod` on non-framework classes, add a keep rule here and to `ANDROID_REQUIRED_KEEP_RULES`, then smoke-test a release build on a phone. Resolve an R8 missing-class error with a reviewed `-dontwarn`, never by turning minify off.
- The first R8 build (QA package, arm64): 84% of the surviving classes were renamed (22,672 of 26,859). The largest unrenamed groups are RevenueCat, React Native and expo-notifications, which keep their own names on purpose.

#### Deobfuscation mapping

Every release build writes `android/app/build/outputs/mapping/release/mapping.txt`, and AGP also embeds the same file in the AAB as `BUNDLE-METADATA/com.android.tools.build.obfuscation/proguard.map`; Play reads it from there. `npm run build:android:aab` deletes the old map before building and fails when no new one is produced. EAS builds embed it the same way. After an authorized upload:

1. Play Console → Test and release → App bundle explorer → the new version → Downloads: confirm a ReTrace mapping file is listed. The Release overview warning about a missing deobfuscation file should be gone.
2. If none is listed, upload that build's `mapping.txt` under App bundle explorer → Downloads → Assets → ReTrace mapping file. Use the map from the same build; a map from any other build garbles the stack traces.
3. Archive `mapping.txt` beside the AAB and its source maps on the private archive drive, named by versionCode. Another build cannot recreate it.
4. Read an obfuscated stack trace locally with `$ANDROID_HOME/cmdline-tools/latest/bin/retrace mapping.txt stacktrace.txt`.

### Store-ready AAB

Preferred command:

```bash
cd apps/mobile
npm run build:android:aab
```

This script is the canonical Google Play packaging flow. It now:

1. auto-selects an Android `versionCode` unless `EXPO_ANDROID_VERSION_CODE` is explicitly provided
2. runs `expo prebuild --platform android --no-install`
3. builds the signed release `.aab`

Artifact:

```text
android/app/build/outputs/bundle/release/app-release.aab
```

### Release Signing Modes

The Android Gradle config now supports two release-signing modes:

1. **Real release signing** for Google Play upload
2. **Explicit debug-sign fallback** for temporary local verification only

Release builds now require one of these:

- a real release keystore configured through environment variables, or
- a local `android/app/keystore.properties` file, or
- the explicit Gradle property `-Pclawket.allowDebugReleaseSigning=true`

If neither a release keystore nor the debug-sign fallback flag is present, Gradle will stop the build with an error.

## Install APK on Device

Install debug APK:

```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

Install release APK:

```bash
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

## Signature Switching

If you switch between differently signed builds, Android may reject the install with:

```text
INSTALL_FAILED_UPDATE_INCOMPATIBLE
```

On the owner's phone, never uninstall `com.p697.clawket`: that deletes the store app's data and pairings. Install a [local QA package](#local-qa-package) beside it instead. Only a QA package, or any build on a dedicated test device, may be replaced:

```bash
adb uninstall com.p697.clawket.qa
adb install android/app/build/outputs/apk/release/app-release.apk
```

## Release Keystore Setup

For store upload, create or obtain an Android upload keystore and keep it outside git.

The repo supports two configuration methods.

### Option A: Local `keystore.properties`

1. Copy:

```bash
cp android-keystore.properties.example android/app/keystore.properties
```

2. Fill in:

```properties
storeFile=/absolute/path/to/clawket-upload.keystore
storePassword=...
keyAlias=upload
keyPassword=...
```

Notes:

- `android/app/keystore.properties` is ignored by git.
- `storeFile` can point anywhere on disk; it does not need to live inside the repo.
- This is the easiest local setup for signed bundles.

If local signing is needed, the recovery flow is:

```bash
cd apps/mobile
./scripts/restore-android-signing.sh
```

That script recreates `android/app/keystore.properties` from:

- `CLAWKET_ANDROID_KEYSTORE_PATH`
- `CLAWKET_ANDROID_KEY_ALIAS` (defaults to `upload`)
- passwords stored in macOS Keychain or passed via env vars

The expected Keychain service names are:

- `clawket-android-keystore-store-password`
- `clawket-android-keystore-key-password`

### Option B: Environment Variables

You can also provide signing values at build time:

```bash
export CLAWKET_ANDROID_KEYSTORE_PATH=/absolute/path/to/clawket-upload.keystore
export CLAWKET_ANDROID_KEYSTORE_PASSWORD=...
export CLAWKET_ANDROID_KEY_ALIAS=upload
export CLAWKET_ANDROID_KEY_PASSWORD=...
```

This is the better fit for CI or ephemeral shell sessions.

## Store-Ready AAB Build

The default Android release path should be EAS Build:

```bash
eas build --platform android --profile production
```

Important:

- `apps/mobile/.env.local` is local-only and is not uploaded to EAS automatically.
- Before the first remote Android build on a machine, sync the current app env into EAS:

```bash
cd apps/mobile
npm run eas:env:sync
```

- Store-distribution Android EAS builds run a pre-install validation step and fail if PostHog or RevenueCat is missing, or if `EXPO_PUBLIC_REVENUECAT_TEST_API_KEY` / `EXPO_PUBLIC_UNLOCK_PRO` are enabled. The local release AAB and APK scripts enforce the same check.

Use the local Gradle path below only as a fallback or recovery flow.

Google Play closed testing can also use a release-signed local `.aab`.

Fallback local build command:

```bash
npm run build:android:aab
```

What it does:

- patches the known Android Gradle source-set issue in `@react-native-menu/menu` and `react-native-keyboard-controller`
- restores the ignored local signing file
- normalizes the generated Expo `android/app/build.gradle` release signing block
- runs `./gradlew app:bundleRelease`
- expects release signing credentials to be configured first

Artifact:

```text
android/app/build/outputs/bundle/release/app-release.aab
```

The fallback local AAB build restores the ignored local signing file automatically before Gradle runs, but it still requires `CLAWKET_ANDROID_KEYSTORE_PATH` plus the keystore passwords.

If dependencies are reinstalled, `npm install` now also runs `./scripts/patch-android-native-deps.sh` via `postinstall`, so the Kotlin source-set fix is re-applied automatically for both standalone mobile installs and root workspace installs with hoisted dependencies.

For a locally installable release APK signed with the same upload key, use:

```bash
npm run build:android:apk
```

If you only want a temporary local release build and do not have the keystore yet, keep using the existing APK path with the debug-sign fallback:

```bash
./gradlew app:assembleRelease -Pclawket.allowDebugReleaseSigning=true
```

That fallback is only for local testing. Do not upload those artifacts to Google Play.

## EAS Build Option

The repo already includes store distribution profiles in `eas.json`.

If you prefer EAS-managed Android credentials and cloud builds, use one of these:

```bash
eas build -p android --profile production
eas build -p android --profile preview
```

Recommended usage:

- use `production` for the Play Console upload build
- use `preview` only for internal distribution

For the first Play upload with EAS, let Expo manage Android credentials unless you already have a keystore you need to preserve.

## Google Play Closed Testing Checklist

Before uploading the first closed-test build, verify:

1. Package name stays `com.p697.clawket`.
2. Version code increases for every uploaded build.
3. Release signing uses the same upload key across future Play uploads.
4. `npm run config:check:android` passes before the build.
5. `EXPO_PUBLIC_REVENUECAT_GOOGLE_API_KEY` is present in `.env.local` or the shell environment.
6. `EXPO_PUBLIC_REVENUECAT_PRO_ENTITLEMENT_ID` matches the RevenueCat entitlement used by the paywall.
7. RevenueCat's customer-specific current Offering contains annual, lifetime, and monthly packages in that order; `EXPO_PUBLIC_REVENUECAT_PRO_OFFERING_ID=pro` is only the no-current fallback.
8. `EXPO_PUBLIC_REVENUECAT_PRO_PACKAGE_ID` is unset for the standard 3.0 Offering; it is only a legacy fallback when an Offering has no annual, lifetime, or monthly package.
9. `EXPO_PUBLIC_REVENUECAT_TEST_API_KEY` is not set.
10. `EXPO_PUBLIC_UNLOCK_PRO` is not set.
11. Privacy policy URL and support email are configured in the app and Play listing.
12. You upload `app-release.aab`, not `app-release.apk`.
13. Play lists the R8 mapping file for the new version, and that build's `mapping.txt` is archived (see "Deobfuscation mapping").

## Android Subscription Readiness

Clawket already uses RevenueCat and the same paywall code path on Android, but Google Play still needs its own billing-side setup and validation.

Before starting Play closed testing, verify:

1. A Google Play app exists for `com.p697.clawket`.
2. Payments profile, tax, and merchant setup are complete in Play Console.
3. The monthly and annual subscriptions have active base plans, and the lifetime one-time product is active with no trial or introductory offer.
4. All three products are attached to the same RevenueCat entitlement used on iOS; lifetime is configured as non-consumable in RevenueCat.
5. RevenueCat serves the customer-specific current Offering: the control Offering is `pro`, experiment variants contain the same annual / lifetime / monthly packages, and metadata uses `default_package` (`annual` or `monthly`) plus boolean `social_proof`.
6. The Android build uses `EXPO_PUBLIC_REVENUECAT_GOOGLE_API_KEY`, not the Apple key.
7. A closed-test build is installed from Play, not only sideloaded locally.

Recommended validation on a Play-delivered closed-test build:

1. Free user sees the Pro paywall at the correct gated entry points.
2. Monthly purchase succeeds.
3. Yearly purchase succeeds.
4. Lifetime purchase succeeds and cannot be purchased again by the same account.
5. Restore / re-login / reinstall still resolves the active entitlement.
6. Existing Pro user sees the correct read-only paywall state.
7. The paywall displays all three packages with store-localized prices and honors the current Offering's metadata.
8. PostHog records normalized Android purchase and restore outcomes, including `cancelled`, `pending`, `offerings_unavailable`, and `store_error:*` reasons.

## Maven Mirror for Mainland China

`android/build.gradle` already places Aliyun Maven mirrors before `google()` and `mavenCentral()`:

- `https://maven.aliyun.com/repository/google`
- `https://maven.aliyun.com/repository/central`
- `https://maven.aliyun.com/repository/gradle-plugin`

Without these mirrors, Gradle may fail in mainland China because Google Maven TLS/network access is unstable.

## Troubleshooting

### Google Maven TLS Handshake Failure

Symptom:

- `expo-modules-core:configureCMakeRelWithDebInfo` fails
- Gradle cannot fetch from `https://dl.google.com/...`

Cause:

- Google Maven is unstable from mainland China networks

Fix:

- keep Aliyun mirrors before `google()` in `android/build.gradle`

### APK Install Failure (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`)

Symptom:

- `adb install -r` fails while switching build signatures

Cause:

- Android does not allow overwriting an installed app signed with a different certificate

Fix: build a [local QA package](#local-qa-package), which installs beside the store app. Never uninstall `com.p697.clawket` from the owner's phone; replace only a QA package or a build on a dedicated test device:

```bash
adb uninstall com.p697.clawket.qa
adb install android/app/build/outputs/apk/release/app-release.apk
```

### Release Signing Config Missing

Symptom:

- `bundleRelease` or `assembleRelease` fails before building
- Gradle reports missing Android release signing config

Cause:

- no `keystore.properties`
- no `CLAWKET_ANDROID_KEY_*` variables
- no explicit debug-sign fallback flag

Fix:

- configure real signing for store builds, or
- rerun local-only APK verification with `-Pclawket.allowDebugReleaseSigning=true`

### USB Connection Instability

Symptom:

- `adb devices` intermittently stops showing the device

Mitigation:

- reconnect the cable
- verify `adb devices` before starting the dev stack or installing an APK

### Truncated Device Screenshots

Symptom:

- a screenshot shows the screen down to a straight horizontal edge, often through a line of text, and plain white below it, including where the system navigation bar should be
- the full-size PNG has no `IEND` chunk (on the SM-A566B its size is 360 bytes plus whole 8204-byte data chunks): the stream stopped part-way, and image viewers draw the rows that never arrived as white

Device QA on 2026-10-01 read three such captures as rendering bugs (a Session Panel list that seemed to stay blank for 2–3 seconds, a roster with two rows after a theme switch, a slow model sheet); screen recordings of the same steps showed complete frames.

Mitigation:

- write the capture on the device, pull it, and check that it ends with the `IEND` chunk before judging what it shows:

```bash
adb shell screencap -p /sdcard/qa.png && adb pull /sdcard/qa.png .
tail -c 8 qa.png | xxd -p   # a complete PNG prints 49454e44ae426082
```

- time transitions from an `adb shell screenrecord` video and its frame timestamps (`ffprobe -show_entries frame=pts_time`), not from screenshots taken seconds apart

## Practical Summary

Use this for daily Android development:

```bash
npm run dev:android
```

Use this when native code changed:

```bash
npx expo run:android
```

Use this when you need a packaged release-variant APK:

```bash
cd android && ./gradlew app:assembleRelease -x lint -x test --configure-on-demand --build-cache -Pclawket.allowDebugReleaseSigning=true -PreactNativeArchitectures=arm64-v8a
```

Use this when you need a store-ready signed AAB for Google Play:

```bash
npm run build:android:aab
```
