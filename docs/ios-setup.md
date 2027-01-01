# iOS Setup

Sprint 2 brings the Noir reference wallet to iPhone. This guide covers building the app for iOS, installing it on a phone, and distributing it through TestFlight.

> [!NOTE]
> This guide is being written during Sprint 2. Week 1 covered the build, Core NFC and TestFlight setup; Week 2 adds wallet key storage and the multi-tag read path. NTAG424 DNA comes in Week 3.

## Declared test device

The SOW validates **one** iPhone model and iOS version. Results on other models are not part of this sprint.

| | Value |
|---|---|
| iPhone model | _to be declared_ (any iPhone 7 or later can read NFC tags) |
| iOS version | _to be declared_ |
| Simulator used for build checks | iPhone 18 Pro Simulator, iOS 27.3 (has no NFC) |
| Xcode | 27 |
| Expo SDK | 57 |

## What the iOS build needs

All of this is already in the repo:

- **Core NFC entitlement and usage string.** The `react-native-nfc-manager` config plugin in [`frontend/app.json`](../frontend/app.json) adds the *NFC Tag Reading* entitlement (NDEF + TAG formats) and `NFCReaderUsageDescription`. Without it, Core NFC sessions fail.
- **Bundle identifier.** `com.noirwallet.app` (`ios.bundleIdentifier` in `app.json`).
- **UIScene life cycle.** Required by apps built with the iOS 27 SDK; handled by the local config plugin added in commit `0ecbabf`.
- **Tag polling.** On iOS, [`nfc.ts`](../frontend/src/services/nfc.ts) requests `NfcA` (mapped to MIFARE, which covers NTAG21x) and `Ndef`. `IsoDep` is left out because ISO 7816 sessions need app-specific AIDs in `Info.plist`; NTAG424 DNA support (Week 3) will add them.

## Wallet keys on iOS

The recovery phrase, wallet secret and each card's agent secret are stored in the iOS Keychain through `expo-secure-store` ([`secureStorage.ts`](../frontend/src/services/secureStorage.ts)) with **when unlocked, this device only** access (`WHEN_UNLOCKED_THIS_DEVICE_ONLY`):

- readable only while the iPhone is unlocked;
- never copied to iCloud Keychain and never restored to another iPhone from a backup. A new phone is restored from the recovery phrase.

The `expo-secure-store` default (`WHEN_UNLOCKED`) can be restored from an encrypted backup, and overwriting an existing item keeps its old setting. A secret saved by an older build is therefore moved once, the first time it is read: it is deleted, written again device-only and read back. If any step fails, the original is put back and the move is tried again on the next read, so a wallet is never lost. Tests: [`frontend/tests/24-ios-keychain.test.ts`](../frontend/tests/24-ios-keychain.test.ts).

The wallet password unlocks the app, and so does phone unlock (Face ID, Touch ID or the passcode). Phone unlock is on by default and can be turned off in **Settings → Unlock & auto-lock → Phone unlock** (`NSFaceIDUsageDescription` is set by the `expo-local-authentication` plugin in `app.json`).

## Reading NTAG213, NTAG215 and NTAG216 on iOS

All three are NFC Forum Type 2 tags. The app opens a Core NFC session for `NfcA` (MIFARE on iOS) and `Ndef`, reads the UID, and sends NXP GET_VERSION as a MIFARE command to tell the three apart. See [Supported NFC Hardware](nfc-hardware.md#hardware-layer-which-chip-is-it). The UID is uppercased, so a tag linked on Android hashes to the same `device_hash` on iOS.

## Apple Developer account

The *NFC Tag Reading* capability is only available to **paid** Apple Developer Program members ($99/year). A free Apple ID can build for the Simulator but cannot sign an NFC app for a real iPhone or use TestFlight.

### Unsigned or sideloaded builds have no NFC

An unsigned IPA (like `noir-unsigned.ipa` on the Beta-Testing release) can be installed with AltStore or Sideloadly and a free Apple ID, but the free signing drops the NFC entitlement. Core NFC then reports `readingAvailable = false`, the same answer as a phone with no reader, even on an iPhone 15.

The app recognises this case (`frontend/src/lib/nfcAvailability.ts`): on an iPhone it says *NFC is off in this build* and points to TestFlight instead of claiming the phone has no NFC reader. Settings shows NFC as *Not in this build*. Wallet, send, receive and QR payments work; linking a card and Tap to Pay need a build signed by a paid account. A free-signed app also stops opening after 7 days.

## Build options

| Goal | Command (from `frontend/`) | Account needed |
|---|---|---|
| Check the build on the Simulator (no NFC) | `npx expo run:ios` or `eas build -p ios --profile ios-simulator` | None |
| Install on your own iPhone over USB | `npx expo run:ios --device --configuration Release` | Paid |
| Install on registered iPhones (ad hoc) | `eas device:create`, then `eas build -p ios --profile preview` | Paid |
| TestFlight | `eas build -p ios --profile production`, then `eas submit -p ios` | Paid |

Every EAS profile extends `base` in [`frontend/eas.json`](../frontend/eas.json), which carries the Testnet contract IDs, so iOS builds point at the same contracts as Android.

## TestFlight pipeline

1. **Create the app record.** In [App Store Connect](https://appstoreconnect.apple.com), go to *Apps → +* and create *Noir* with bundle ID `com.noirwallet.app`. EAS can also create it on the first submit.
2. **Build.** `eas build -p ios --profile production`. On the first run EAS asks for your Apple ID and creates the distribution certificate and provisioning profile (with the NFC entitlement). `autoIncrement` bumps the build number on every build.
3. **Submit.** `eas submit -p ios --latest`. The first time, EAS asks for the App Store Connect app ID. Save it under `submit.production.ios.ascAppId` in `eas.json` so later submits don't ask again.
4. **Testers.** In App Store Connect, open *TestFlight*:
   - *Internal testers* (people on your App Store Connect team) can install as soon as the build finishes processing.
   - *External testers* (anyone with an email) need one short Beta App Review for the first build.
5. **Install.** Testers install Apple's TestFlight app, open the invite, and tap *Install*. Builds expire after 90 days.

Never put Apple credentials or API keys in `eas.json`; use `eas credentials` or `eas env`.

## NFC on iPhone: how it differs from Android

| | Android | iOS |
|---|---|---|
| NFC on/off | User toggle; the app can open the setting | Always on; no setting |
| Reading | Background dispatch or app session | Only inside an app session, which shows Apple's system sheet |
| Antenna | Usually the upper back | Top edge of the phone |
| Session limit | None | Core NFC ends a session after about 60 seconds |
| Tag types | NfcA, Ndef, IsoDep, … | MIFARE (NTAG21x), ISO 7816 (needs AIDs), ISO 15693, FeliCa |

Both platforms report the tag UID as uppercase hex, so a tag linked on Android hashes to the same `device_hash` on iOS. See [Supported NFC Hardware](nfc-hardware.md).

Related: [Supported NFC Hardware](nfc-hardware.md) · [Installation](installation.md)
