import { Platform } from 'react-native'

/**
 * Wording for the phone's own unlock. iPhones have Face ID / Touch ID and a
 * passcode, not a "fingerprint" or "screen lock / pattern", so the copy
 * follows the platform.
 */
const ios = Platform.OS === 'ios'

export const unlockCopy = {
  /** Sentence fragment: "You can also turn on … in Security settings." */
  setupHint: ios ? 'Face ID or passcode unlock' : 'fingerprint or phone unlock',
  securitySubtitle: ios
    ? 'Face ID, Touch ID or passcode before the password'
    : 'Fingerprint, face or phone PIN before the password',
  securityUnavailable: ios
    ? 'Set a passcode on your iPhone to use this'
    : 'Set a screen lock on your phone to use this',
  biometricAction: ios ? 'Use Face ID or Touch ID' : 'Use fingerprint or face',
  deviceAction: ios ? 'Use iPhone passcode' : 'Use phone screen lock',
}
