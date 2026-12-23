import { Platform } from 'react-native'
import { NFCTag } from '@/types'
import { logger } from '@/lib/logger'
import { detectTagModel, GET_VERSION_COMMAND } from '@/lib/nfcHardware'
import {
  classifyNfcUnavailable,
  nfcUnavailableCopy,
  NO_CARD_DETECTED,
  type NfcUnavailableReason,
} from '@/lib/nfcAvailability'

/**
 * react-native-nfc-manager is a NATIVE module. It is unavailable in Expo Go and
 * in web builds, where importing/using it throws and blanks the whole app.
 *
 * We therefore load it defensively via require() inside a try/catch. When it is
 * unavailable, every method degrades gracefully (isSupported() → false) so the
 * UI still boots and simply disables NFC entry points. On a custom dev client /
 * production build the native module loads normally.
 */
let NfcManager: any = null
let NfcTech: any = null
let Ndef: any = null

try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mod = require('react-native-nfc-manager')
  NfcManager = mod.default ?? mod
  NfcTech = mod.NfcTech
  Ndef = mod.Ndef
} catch {
  NfcManager = null
}

/**
 * Tests only: swap in a fake react-native-nfc-manager. The module is loaded
 * with require(), which test mocks can't intercept.
 */
export function setNfcModuleForTests(mod: { default?: any; NfcTech?: any; Ndef?: any } | null): void {
  NfcManager = mod ? (mod.default ?? mod) : null
  NfcTech = mod?.NfcTech ?? null
  Ndef = mod?.Ndef ?? null
}

/**
 * Wait for `requestTechnology` with a hard deadline. Cancelling the native
 * request is not enough: when CoreNFC can't start a session at all (iOS
 * Simulator, iPads, iPhones without NFC) the native callback never fires, so
 * the promise would hang forever and the UI would spin. Rejects on timeout.
 */
export function requestWithTimeout(request: Promise<unknown>, timeoutMs: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      NfcManager?.cancelTechnologyRequest?.()?.catch?.(() => {})
      reject(new Error('NFC request timed out'))
    }, timeoutMs)
  })
  return Promise.race([request, timeout]).finally(() => clearTimeout(timer))
}

class NFCService {
  private initialized = false

  /** True only when the native NFC module is loaded (not Expo Go / web). */
  get available(): boolean {
    return !!NfcManager
  }

  async initialize(): Promise<boolean> {
    if (!NfcManager) return false
    try {
      await NfcManager.start()
      this.initialized = true
      return true
    } catch {
      return false
    }
  }

  async isSupported(): Promise<boolean> {
    if (!NfcManager) return false
    try {
      return await NfcManager.isSupported()
    } catch {
      return false
    }
  }

  /** Why NFC can't be used on this phone and build, or null when it can. See lib/nfcAvailability.ts. */
  async unavailableReason(): Promise<NfcUnavailableReason | null> {
    return classifyNfcUnavailable(
      { os: Platform.OS, isPad: Platform.OS === 'ios' && !!(Platform as { isPad?: boolean }).isPad },
      { hasNativeModule: !!NfcManager, readingAvailable: await this.isSupported() },
    )
  }

  /**
   * The sentence to show when a tap read came back empty: the real reason
   * when NFC can't work at all, otherwise "no card detected".
   */
  async noCardMessage(): Promise<string> {
    const reason = await this.unavailableReason()
    return reason ? nfcUnavailableCopy(reason).short : NO_CARD_DETECTED
  }

  async isEnabled(): Promise<boolean> {
    if (!NfcManager) return false
    try {
      return await NfcManager.isEnabled()
    } catch {
      return false
    }
  }

  async goToSettings(): Promise<boolean> {
    // iOS has no NFC toggle or settings page — NFC is always on when supported.
    if (!NfcManager || Platform.OS === 'ios') return false
    try {
      await NfcManager.goToNfcSetting()
      return true
    } catch {
      return false
    }
  }

  /** 15 s by default: finding the phone's NFC spot takes most people longer than 5. */
  async readTag(timeoutMs = 15_000): Promise<NFCTag | null> {
    if (!NfcManager || !NfcTech) return null
    if (!(await this.isSupported())) return null

    try {
      // Request NFC technology. On iOS the library maps NfcA → MifareIOS (which
      // covers NTAG21x and reports its UID). IsoDep is left out on iOS: ISO 7816
      // sessions need app-specific AIDs in Info.plist, which Noir doesn't use yet.
      // Android connects the first tech in the list the tag supports; NfcA goes
      // first so GET_VERSION can be sent (getTag still reports the NDEF size).
      const techs =
        Platform.OS === 'ios'
          ? [NfcTech.NfcA, NfcTech.Ndef]
          : [NfcTech.NfcA, NfcTech.Ndef, NfcTech.IsoDep]
      await requestWithTimeout(
        NfcManager.requestTechnology(techs, {
          alertMessage: 'Tap your RFID sticker or NFC card against the back of your phone',
        }),
        timeoutMs,
      )

      // Get the tag
      const tag = await NfcManager.getTag()
      if (!tag?.id) return null

      // Handle different ID formats. Both platforms report uppercase hex today;
      // uppercase anyway so a card linked on Android hashes the same on iOS.
      let uid = ''
      if (typeof tag.id === 'string') {
        uid = tag.id
      } else if (Array.isArray(tag.id)) {
        // Convert byte array to hex string
        uid = tag.id.map((byte: number) => byte.toString(16).padStart(2, '0')).join('')
      } else {
        uid = String(tag.id)
      }
      uid = uid.toUpperCase()

      // Which chip is it? Best effort: a failure here never fails the read.
      const { model } = detectTagModel({ version: await this.readVersion(), maxSize: tag.maxSize })

      // iOS keeps its system NFC sheet open until the session ends — tell the
      // user the read worked before finally{} closes it.
      if (Platform.OS === 'ios') await NfcManager.setAlertMessageIOS?.('Tag read')?.catch?.(() => {})

      return {
        uid,
        type: tag.type ?? 'unknown',
        isWritable: tag.isWritable ?? true,
        maxCapacity: tag.maxSize ?? 0,
        model,
        ndefUrl: firstNdefUrl(tag.ndefMessage),
      }
    } catch (error) {
      // No tag in time, or the user cancelled: normal, the screen offers a retry.
      logger.warn('NFC readTag:', (error as Error)?.message ?? error)
      return null
    } finally {
      try {
        await NfcManager.cancelTechnologyRequest()
      } catch {}
    }
  }

  /**
   * Send NXP GET_VERSION to the connected tag. Must run inside an open
   * technology request. Returns null when the tag refuses it (e.g. NTAG424 DNA
   * answers it only over ISO-DEP, or Android connected a tech other than NfcA).
   */
  private async readVersion(): Promise<number[] | null> {
    try {
      const response =
        Platform.OS === 'ios'
          ? await NfcManager.sendMifareCommandIOS(GET_VERSION_COMMAND)
          : await NfcManager.nfcAHandler.transceive(GET_VERSION_COMMAND)
      return Array.isArray(response) ? response : null
    } catch {
      return null
    }
  }

  async writeTag(data: Record<string, string>, timeoutMs = 15000): Promise<boolean> {
    if (!NfcManager || !NfcTech || !Ndef) return false
    if (!(await this.isSupported())) return false

    try {
      // requestTechnology() waits indefinitely for a tag. If the user already
      // pulled the card away after the initial scan, provisioning would hang on
      // "Writing to NFC tag..." forever — give up after timeoutMs.
      await requestWithTimeout(
        NfcManager.requestTechnology(NfcTech.Ndef, {
          alertMessage: 'Hold your tag against the phone to link it',
        }),
        timeoutMs,
      )

      const bytes = Ndef.encodeMessage([
        Ndef.textRecord(data.walletAddress ?? ''),
        Ndef.textRecord(data.deviceLabel ?? ''),
        Ndef.uriRecord(data.activationUrl ?? ''),
      ])

      if (bytes) {
        await NfcManager.writeNdefMessage(bytes)
      }
      if (Platform.OS === 'ios') await NfcManager.setAlertMessageIOS?.('Tag linked')?.catch?.(() => {})
      return true
    } catch (error) {
      logger.warn('NFC writeTag failed or timed out:', (error as any)?.message ?? error)
      return false
    } finally {
      try {
        await NfcManager.cancelTechnologyRequest()
      } catch {}
    }
  }

  /** Stop a scan in progress, e.g. when the person taps Cancel or leaves the screen. */
  async cancelRead(): Promise<void> {
    try {
      await NfcManager?.cancelTechnologyRequest?.()
    } catch {}
  }

  async cleanup(): Promise<void> {
    if (!NfcManager) return
    try {
      await NfcManager.cancelTechnologyRequest()
      NfcManager.setEventListener('NfcManagerDiscoverTag', null)
      NfcManager.setEventListener('NfcManagerSessionClosed', null)
    } catch {}
    this.initialized = false
  }
}

/** The first URI record's URL in an NDEF message (react-native-nfc-manager shape), or undefined. */
export function firstNdefUrl(message: unknown): string | undefined {
  if (!Array.isArray(message)) return undefined
  for (const rec of message as { tnf?: number; type?: number[] | string; payload?: number[] }[]) {
    const type = Array.isArray(rec.type) ? String.fromCharCode(...rec.type) : rec.type
    if (rec.tnf !== 1 || type !== 'U' || !Array.isArray(rec.payload)) continue
    try {
      const url = Ndef?.uri?.decodePayload ? Ndef.uri.decodePayload(rec.payload) : decodeUri(rec.payload)
      if (typeof url === 'string' && url) return url
    } catch { /* not a URI we can read */ }
  }
  return undefined
}

// NFC Forum URI record prefixes (first payload byte).
const URI_PREFIX = ['', 'http://www.', 'https://www.', 'http://', 'https://']
function decodeUri(payload: number[]): string {
  return (URI_PREFIX[payload[0]] ?? '') + String.fromCharCode(...payload.slice(1))
}

export const nfcService = new NFCService()
