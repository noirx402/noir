---
tags: [flow]
---

# Flow - Tap to Pay

Zero-interaction x402 payment. See [[Noir Wallet]].

> **Card PIN (2027-01-01):** a card with a PIN is paid like a debit card at a
> shop. After the tap, the cardholder types the PIN on the tapped phone; it is
> sealed to the card's agent key and sent with the relay request; the owner's
> phone checks it (3 wrong = locked) and pays with `payment_escrow.pay`; the
> tapped phone checks the tx on-chain and shows it as confirmed. No contract
> change. Details: `docs/custody.md#card-pin`, code `frontend/src/lib/cardPin.ts`.

1. [[MerchantPosScreen]] enters amount, arms terminal ([[ReadyToTapIndicator]])
2. Tag tapped → [[NFCService]] reads UID → SHA-256 hash
3. [[x402]] agent signs → [[PaymentEscrow]] `authorize` (escrow path) **or** custodial `/payment/tap` via [[ApiService]] → [[Backend]]
4. Funds debited instantly — no unlock, no app, no confirmation
5. Result surfaced via [[Toast]]; history updated in [[useAppStore]]

Depends on prior [[Flow - Device Provisioning]].
