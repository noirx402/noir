/**
 * Why NFC can't be used, and what to tell the user.
 *
 * "Unsupported" has three different causes that need different words:
 *
 * - `no-native-module`: Expo Go or web. The NFC native module isn't in the app.
 * - `not-entitled`: iOS only. The iPhone has NFC, but this copy of the app was
 *   signed without Apple's NFC Tag Reading entitlement (an unsigned IPA
 *   sideloaded with a free Apple ID, or a Simulator build). Core NFC then
 *   reports `readingAvailable = false`, exactly like a phone with no reader.
 *   Every iPhone that can run Noir (iOS 16.4+, iPhone 8 or later) has NFC,
 *   so on an iPhone a false answer means the build, not the hardware.
 * - `no-hardware`: an Android phone or an iPad with no NFC reader.
 *
 * Telling an iPhone 15 user "this phone has no NFC reader" is wrong and sends
 * them looking for a hardware fault; this module keeps the copy accurate.
 */

export type NfcUnavailableReason = 'no-native-module' | 'not-entitled' | 'no-hardware'

export interface NfcPlatform {
  os: string
  isPad: boolean
}

/** Pure: decide the reason from what the platform reports. Null means NFC is usable. */
export function classifyNfcUnavailable(
  { os, isPad }: NfcPlatform,
  { hasNativeModule, readingAvailable }: { hasNativeModule: boolean; readingAvailable: boolean },
): NfcUnavailableReason | null {
  if (!hasNativeModule) return 'no-native-module'
  if (readingAvailable) return null
  if (os === 'ios' && !isPad) return 'not-entitled'
  return 'no-hardware'
}

export interface NfcUnavailableCopy {
  title: string
  message: string
  /** One sentence for inline errors on the Send, Receive and Merchant screens. */
  short: string
  /** Value for the NFC row in Settings. */
  status: string
}

export function nfcUnavailableCopy(reason: NfcUnavailableReason): NfcUnavailableCopy {
  switch (reason) {
    case 'not-entitled':
      return {
        title: 'NFC is off in this build',
        message:
          'Your iPhone has NFC, but this copy of Noir was installed without Apple’s NFC permission, which sideloaded builds don’t get. Install Noir from TestFlight to link cards and tap to pay. You can still send and receive XLM.',
        short: 'This copy of Noir can’t use NFC on iPhone. Install it from TestFlight to tap cards.',
        status: 'Not in this build',
      }
    case 'no-native-module':
      return {
        title: 'NFC isn’t available here',
        message: 'This version of the app was built without NFC support. Use the release app to link cards and tap to pay.',
        short: 'This version of the app was built without NFC support.',
        status: 'Unavailable',
      }
    case 'no-hardware':
    default:
      return {
        title: 'This phone can’t read cards',
        message: 'It has no NFC reader. You can still send and receive XLM — just not tap to pay.',
        short: 'This phone has no NFC reader, so it can’t read cards.',
        status: 'No NFC reader',
      }
  }
}

export const NO_CARD_DETECTED = 'No card detected — hold the card flat against the back of the phone and try again.'
