# Supported NFC Hardware

Sprint 1 validated exactly **one** tag type: **NXP NTAG213**, read by an **Android** phone with NFC.

Sprint 2 extends this to iOS and to four NXP tags behind one hardware layer. Status as of Sprint 2, Week 2:

| Tag | Supported in code | Validated for payment | Taps authenticated |
|-----|-------------------|-----------------------|--------------------|
| NTAG213 | ✅ Android + iOS, unit-tested on both read paths | ✅ Android (Sprint 1); iOS on-device run pending | No (static UID) |
| NTAG215 | ✅ Android + iOS, unit-tested on both read paths (Week 2) | ⏳ on-device run with a physical tag pending | No (static UID) |
| NTAG216 | ✅ Android + iOS, unit-tested on both read paths (Week 2) | ⏳ on-device run with a physical tag pending | No (static UID) |
| NTAG424 DNA | 🟡 parser ready; the app reads its SUN URL from NDEF | ⏳ on-device run pending | ✅ SUN check in code and unit-tested (see below) |

## NTAG213 at a glance

| Property | Value |
|----------|-------|
| Standard | ISO/IEC 14443 Type A, NFC Forum Type 2 Tag |
| UID | 7 bytes, factory-programmed, read-only |
| User memory | 144 bytes (NDEF) — **not used by Noir** |
| Read range | A few centimetres (phone antenna dependent) |
| Formats | Stickers, cards, key fobs, wristbands, all with the same chip |
| Cost | Commodity; widely sold in packs |

Buy tags labelled "NTAG213". Mifare Classic tags are a different chip family, and many Android phones cannot read them.

## What Noir reads and what it stores

**The tag is only an identifier.** Noir reads the tag's UID and nothing else. It does not write to the tag during provisioning or payment, and the tag never holds:

- Stellar secret keys or seed phrases
- signing credentials of any kind
- balances or policy data

A cloned UID cannot spend anything on its own. Spending needs the agent key, which stays in the phone's SecureStore. The agent can only spend inside its on-chain policy (asset, per-payment cap, expiry), and the owner can revoke it at any time. See [Architecture → Trust boundaries](architecture.md#7-trust-boundaries).

## How a tag becomes a `device_hash`

1. **Read.** [`frontend/src/services/nfc.ts`](../frontend/src/services/nfc.ts) uses `react-native-nfc-manager` and requests `NfcA`, `Ndef` or `IsoDep` (iOS: `NfcA` and `Ndef`). It returns the tag's `id` as an **uppercase** hex string on both platforms: the library's string form, or a byte array converted to hex, then uppercased.
2. **Hash.** The app computes `SHA-256` over the **UTF-8 bytes of that UID string** (not the raw 7 bytes):

   ```ts
   // frontend/src/lib/cardTap.ts — also used by DeviceProvisioningScreen and MerchantPosScreen
   import { sha256 } from '@noble/hashes/sha2.js'
   const hash = Buffer.from(sha256(new TextEncoder().encode(uid))).toString('hex')
   ```

3. **On-chain.** The 32-byte digest is passed as `device_hash: BytesN<32>` to `device_registry.register`, `agent_registry.register_agent` and `payment_escrow.*`. The raw UID never leaves the phone.

> [!IMPORTANT]
> Every reader of a tag must format the UID string **identically**, or it will compute a different hash and the tag will look unregistered. If you build your own terminal, use the same library or reproduce the exact string, then hash its UTF-8 bytes.

Reproduce a hash on the command line:

```bash
printf '%s' '<UID string exactly as read>' | sha256sum
```

## Hardware layer: which chip is it?

The UID says *which* tag it is; the hardware layer in [`frontend/src/lib/nfcHardware.ts`](../frontend/src/lib/nfcHardware.ts) says *what kind* of tag it is. Every `NFCTag` returned by `nfcService.readTag()` now carries a `model`: `NTAG213`, `NTAG215`, `NTAG216`, `NTAG424_DNA` or `unknown`. Detection never fails a read; if nothing matches, the model is `unknown` and the UID flow works as before.

Signals, strongest first:

1. **GET_VERSION** (NXP command `0x60`), sent inside the same NFC session: `nfcAHandler.transceive` on Android, `sendMifareCommandIOS` on iOS. The answer names the chip exactly:

   | Chip | GET_VERSION response | Storage byte | Protocol byte |
   |------|----------------------|--------------|---------------|
   | NTAG213 | `00 04 04 02 01 00 0F 03` | `0F` | `03` (Type 2) |
   | NTAG215 | `00 04 04 02 01 00 11 03` | `11` | `03` |
   | NTAG216 | `00 04 04 02 01 00 13 03` | `13` | `03` |
   | NTAG424 DNA | `04 04 02 30 00 11 05` (ISO-DEP) | `11` | `05` (ISO 14443-4) |

   NTAG215 and NTAG424 DNA share storage byte `11`, so the parser checks the protocol byte too.
2. **NDEF capacity** (Android only), when GET_VERSION is refused: about 137 bytes → NTAG213, 492–504 → NTAG215, 868–888 → NTAG216. Capacity cannot identify an NTAG424 DNA.

Android connects the first technology in the request list that the tag supports. `NfcA` is listed first so GET_VERSION can be sent; the UID, and so the `device_hash`, is the same whichever technology connects.

Unit tests: [`frontend/tests/03b-nfc-hardware.test.ts`](../frontend/tests/03b-nfc-hardware.test.ts) (datasheet responses for all four chips, unknown vendors, capacity fallback) and [`frontend/tests/25-nfc-cross-platform.test.ts`](../frontend/tests/25-nfc-cross-platform.test.ts), which reads each NTAG21x through `nfcService.readTag()` as iOS and as Android:

- each model is detected on both platforms;
- the same tag gives the same UID, and so the same `device_hash`, on both (iOS reports lowercase hex, Android a byte array; both are uppercased before hashing), so a card linked on one phone pays on the other;
- iOS asks the chip over Core NFC (MIFARE command) and never opens an ISO-DEP session; Android asks over NfcA and falls back to the NDEF capacity.

### The tag model on a linked card

The model detected while linking is saved with the card (`Device.tagModel`) and shown after the read and on the card's page, for example *NTAG215 · ID only* or *NTAG424 DNA · signed taps*. Cards linked before Sprint 2 show *Not recorded*. Recording the model on-chain in `device_registry` is the Week 3 contract change.

## iOS setup

See [iOS Setup](ios-setup.md) for the Core NFC entitlement, signing and TestFlight. In short: NFC is always on, reading happens only inside Apple's system sheet, and the antenna is at the top edge of the iPhone.

## Android setup

- **Permission.** [`frontend/app.json`](../frontend/app.json) declares only `android.permission.NFC` for NFC. Nothing else is needed.
- **Phone.** NFC must be switched on (Settings → Connected devices → NFC). The app detects it is off and offers to open the setting (`nfcService.isEnabled()` / `goToSettings()`).
- **Build.** NFC needs native code, so use a development build or the release APK. Expo Go and the Android emulator have no NFC.
- **Timeouts.** Reads time out after 5–10 seconds depending on the screen. Hold the tag flat against the phone's NFC antenna, usually the upper back.

## Validated scenarios

| Scenario | Where it is tested |
|----------|--------------------|
| UID read → SHA-256 → registration | `DeviceProvisioningScreen`; unit tests in `frontend/tests/03-nfc.test.ts`. Live Testnet registration with a simulated 7-byte NTAG213 UID, hashed the same way: [`week2-testnet-flow-*.md`](../deploy-evidence/week2-testnet-flow-20261009T044804Z.md) |
| Tag already owned by another wallet is refused | Live Testnet run, step 5 (`DeviceOwnedByOtherWalletError`, nothing signed) |
| Duplicate registration rejected on-chain | `device_registry` returns `AlreadyRegistered = 4`; `agent_registry` returns `AlreadyRegistered = 3` (`test_duplicate_registration_rejected`) |
| Revoked tag can be registered again | `test_revoke_removes_entry_enabling_re_registration` |
| Physical NTAG213 on a real phone | ⏳ To do: on-device run still pending (see [to-do](README.md#still-to-do)) |

## Tap authenticity with NTAG 424 DNA (SUN)

An NTAG 213/215/216 UID is fixed and can be copied to another tag. A UID alone
must never move money, and in Noir it can't: every payment is signed by the
card's agent key on the owner's phone, inside the on-chain policy.

An NTAG 424 DNA adds proof that the tap came from the real card, now. Set up for
SUN (Secure Unique NFC, NXP AN12196), it writes a fresh proof into its NDEF URL
on every tap, for example `https://…/t?picc_data=<32 hex>&cmac=<16 hex>`:

- `picc_data` is the UID and a tap counter, AES-encrypted with the card's
  SDM Meta Read key.
- `cmac` is a MAC over the tap, keyed from the SDM File Read key, the UID and
  the counter.

How Noir uses it:

1. The merchant's phone reads the NDEF URL (`NFCTag.ndefUrl`) and puts
   `{ picc, cmac }` into the signed payment request. It can't check the proof:
   it has no keys.
2. The owner's phone holds the card's two AES keys, the UID and the last counter
   it accepted (secure storage `x402.sun.<hash>`). It decrypts, checks the MAC
   and the UID, and requires the counter to be higher than the last one, so a
   recorded or copied tap is refused. Only then does it consider paying.
3. A card with SUN keys set **must** send a proof: a request without one is
   refused.

Code: `parseSunUrl` / `verifySun` in `@noirx402/agent-sdk` (`sdk/agent-sdk/src/sun.ts`),
tested against the AN12196 example vector; the owner-side check is in
`frontend/src/services/paymentRelay.ts`. Writing the SUN configuration to a
blank 424 (ChangeFileSettings over ISO-DEP) is not in the app yet: set the card
up with NXP's TagXplorer or TagWriter and enter its keys on the owner's phone.

## Not supported

MIFARE Classic, NFC hardware other than the four NXP tags above (including bank cards and wearables), HCE phone-as-card, and storing data on tags.

Related: [iOS Setup](ios-setup.md) · [Walkthrough](walkthrough.md) · [Architecture](architecture.md)
