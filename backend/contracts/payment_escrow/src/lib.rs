#![no_std]
use soroban_sdk::{contract, contractevent, contractimpl, contracttype, contracterror, panic_with_error, Address, BytesN, Env, IntoVal, Val};

pub mod agent_registry {
    soroban_sdk::contractimport!(
        file = "../../target/wasm32v1-none/release/agent_registry.wasm"
    );
}

pub mod device_registry {
    soroban_sdk::contractimport!(
        file = "../../target/wasm32v1-none/release/device_registry.wasm"
    );
}

/// TTL policy (in ledgers, ~5 s each): the instance and every persistent
/// entry this contract writes are bumped to ~30 days whenever they drop below
/// ~29 days, so balances, pending payments and nonces never get archived
/// while in use.
const DAY_IN_LEDGERS: u32 = 17_280;
const BUMP_TO: u32 = 30 * DAY_IN_LEDGERS;
const BUMP_THRESHOLD: u32 = BUMP_TO - DAY_IN_LEDGERS;

/// Most pending payments one `claim` call pays out. Each one is a storage
/// read and delete, and a transaction may only touch so many entries; a
/// merchant with more simply calls `claim` again. Keeps `claim` within
/// transaction limits however many payments are queued.
pub const MAX_CLAIM_BATCH: u32 = 25;

/// How far ahead of the ledger clock a nonce may be, in milliseconds.
/// Nonces only have to increase, and the SDK/app use `Date.now()` (ms) or
/// small counters, so both fit under `ledger_timestamp * 1000 + 1 day`. The
/// bound stops a nonce like `u64::MAX` from bricking the (device, agent)
/// slot forever: the worst a signed far-ahead nonce can do is pause it for
/// about a day.
pub const MAX_NONCE_LEAD_MS: u64 = 86_400_000;

#[contracttype]
pub enum DataKey {
    /// Instance storage: set once by `initialize`.
    Admin,
    /// Instance storage.
    AgentRegistry,
    /// Instance storage.
    DeviceRegistry,
    EscrowBalance(BytesN<32>),
    /// The token a device's escrow balance is held in. Balances are plain
    /// numbers, so every movement must use this token or a deposit in one
    /// token could be withdrawn in another.
    EscrowToken(BytesN<32>),
    /// The device owner (in device_registry) when the escrow went from empty
    /// to funded. Only this address can withdraw it (`defund_escrow`,
    /// `sweep_on_revoke`), and nobody else can fund or spend it while it holds
    /// a balance. Device hashes are public, so without this anyone could
    /// re-register a revoked hash and withdraw what was left behind.
    EscrowOwner(BytesN<32>),
    /// Per (merchant, token) FIFO of pending `authorize` payments:
    /// next index to pay out (starts at 1).
    PendingHead((Address, Address)),
    /// Per (merchant, token): last index handed out.
    PendingTail((Address, Address)),
    /// Per (merchant, token): sum of the queued amounts.
    PendingTotal((Address, Address)),
    PendingPayment((Address, Address, u32)),
    AuthNonce((BytesN<32>, Address)),
    /// Spending in the current policy window per (device, agent).
    PeriodSpend((BytesN<32>, Address)),
}

/// What an agent has spent in its current policy window.
#[contracttype]
#[derive(Clone)]
pub struct PeriodSpend {
    /// Ledger timestamp the current window started at.
    pub window_start: u64,
    /// Total authorized in this window.
    pub spent: i128,
}

#[contracttype]
pub struct Payment {
    pub device_hash: BytesN<32>,
    /// Token the payment was authorized in; `claim` only pays it out in this token.
    pub asset: Address,
    pub amount: i128,
    pub timestamp: u64,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    InsufficientBalance = 2,
    AgentNotAuthorized = 3,
    NotDeviceOwner = 4,
    NothingToClaim = 5,
    DuplicateAuth = 6,
    AgentStillActive = 7,
    /// fund_escrow for a device hash device_registry does not know. Refused
    /// because defund/sweep resolve the owner through device_registry, so a
    /// deposit for an unregistered device could never be recovered.
    DeviceNotRegistered = 8,
    /// The token does not match the one the device's escrow is held in.
    InvalidAsset = 9,
    /// The merchant is the escrow contract itself; the payment could never be claimed.
    InvalidRecipient = 10,
    /// Deposit or withdrawal amount is zero or negative.
    InvalidAmount = 11,
    /// The payment would take the agent past its policy's period cap
    /// (`AgentPolicy.period_cap` per `period_secs`).
    PeriodCapExceeded = 12,
    /// An amount sum would overflow i128.
    Overflow = 13,
    /// The nonce is more than `MAX_NONCE_LEAD_MS` ahead of the ledger clock (in ms).
    NonceTooFar = 14,
}

#[contract]
pub struct PaymentEscrow;

/// Emitted when escrow is funded. Topics: ("fund", device_hash).
/// Data: map { amount, token }.
#[contractevent(topics = ["fund"])]
pub struct FundEvent {
    #[topic]
    pub device_hash: BytesN<32>,
    pub token: Address,
    pub amount: i128,
}

/// Emitted when a payment is authorized into the merchant's pending queue.
/// Topics: ("authorize", device_hash, merchant). Data: map { amount, token }.
#[contractevent(topics = ["authorize"])]
pub struct AuthorizeEvent {
    #[topic]
    pub device_hash: BytesN<32>,
    #[topic]
    pub merchant: Address,
    pub token: Address,
    pub amount: i128,
}

/// Emitted when `pay` sends a payment straight to the recipient.
/// Topics: ("pay", device_hash, recipient). Data: map { amount, token }.
#[contractevent(topics = ["pay"])]
pub struct PayEvent {
    #[topic]
    pub device_hash: BytesN<32>,
    #[topic]
    pub recipient: Address,
    pub token: Address,
    pub amount: i128,
}

/// Emitted when a merchant claims pending payments. Topics: ("claim", merchant).
/// Data: map { token, total }.
#[contractevent(topics = ["claim"])]
pub struct ClaimEvent {
    #[topic]
    pub merchant: Address,
    pub token: Address,
    pub total: i128,
}

/// Emitted when escrow is defunded. Topics: ("defund", device_hash).
/// Data: map { amount, owner, token } — `owner` received the funds.
#[contractevent(topics = ["defund"])]
pub struct DefundEvent {
    #[topic]
    pub device_hash: BytesN<32>,
    pub token: Address,
    pub owner: Address,
    pub amount: i128,
}

/// Emitted when escrow is swept on agent revocation. Topics: ("sweep", device_hash).
/// Data: map { balance, owner, token } — `owner` received the funds.
#[contractevent(topics = ["sweep"])]
pub struct SweepEvent {
    #[topic]
    pub device_hash: BytesN<32>,
    pub token: Address,
    pub owner: Address,
    pub balance: i128,
}

#[contractimpl]
impl PaymentEscrow {
    pub fn initialize(env: Env, admin: Address, agent_registry_id: Address, device_registry_id: Address) {
        admin.require_auth();
        let storage = env.storage().instance();
        if storage.has(&DataKey::Admin) {
            panic_with_error!(&env, Error::AlreadyInitialized);
        }
        storage.set(&DataKey::Admin, &admin);
        storage.set(&DataKey::AgentRegistry, &agent_registry_id);
        storage.set(&DataKey::DeviceRegistry, &device_registry_id);
        bump_instance(&env);
    }

    /// Deposit `amount` of `token` from `wallet` into the device's escrow.
    ///
    /// When the escrow is empty, the device's current owner in
    /// device_registry is recorded as the escrow owner (the only address
    /// that can ever withdraw it) and `token` becomes the escrow token. A
    /// funded escrow only takes more of the same token, and only while the
    /// device still belongs to that recorded owner (`NotDeviceOwner`
    /// otherwise: a new registrant of the hash must wait until the previous
    /// owner has withdrawn).
    pub fn fund_escrow(
        env: Env,
        token: Address,
        wallet: Address,
        device_hash: BytesN<32>,
        amount: i128,
    ) {
        wallet.require_auth();

        if amount <= 0 {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        let owner = Self::device_owner(&env, &device_hash)
            .unwrap_or_else(|| panic_with_error!(&env, Error::DeviceNotRegistered));

        let key = DataKey::EscrowBalance(device_hash.clone());
        let current = read_i128(&env, &key);

        let token_key = DataKey::EscrowToken(device_hash.clone());
        let owner_key = DataKey::EscrowOwner(device_hash.clone());
        if current > 0 {
            // A funded escrow only takes more of the token it already holds,
            // for the owner it already belongs to.
            if env.storage().persistent().get::<_, Address>(&token_key) != Some(token.clone()) {
                panic_with_error!(&env, Error::InvalidAsset);
            }
            if env.storage().persistent().get::<_, Address>(&owner_key) != Some(owner.clone()) {
                panic_with_error!(&env, Error::NotDeviceOwner);
            }
        }

        let token_client = soroban_sdk::token::Client::new(&env, &token);
        token_client.transfer(&wallet, &env.current_contract_address(), &amount);

        let new_balance = current
            .checked_add(amount)
            .unwrap_or_else(|| panic_with_error!(&env, Error::Overflow));
        set_bumped(&env, &key, &new_balance);
        set_bumped(&env, &token_key, &token);
        set_bumped(&env, &owner_key, &owner);
        bump_instance(&env);

        FundEvent { device_hash, token, amount }.publish(&env);
    }

    /// Tap-to-pay into the merchant's pending queue for `asset`; the merchant
    /// collects with `claim(asset, merchant)`.
    pub fn authorize(
        env: Env,
        agent: Address,
        device_hash: BytesN<32>,
        merchant: Address,
        asset: Address,
        amount: i128,
        nonce: u64,
    ) {
        Self::debit_card(&env, &agent, &device_hash, &merchant, &asset, amount, nonce);

        // One FIFO queue per (merchant, token): payments in one token can
        // never hold up a claim in another.
        let queue = (merchant.clone(), asset.clone());
        let tail_key = DataKey::PendingTail(queue.clone());
        let tail: u32 = env.storage().persistent().get(&tail_key).unwrap_or(0);
        let idx = tail
            .checked_add(1)
            .unwrap_or_else(|| panic_with_error!(&env, Error::Overflow));
        set_bumped(&env, &tail_key, &idx);

        let total_key = DataKey::PendingTotal(queue.clone());
        let total = read_i128(&env, &total_key)
            .checked_add(amount)
            .unwrap_or_else(|| panic_with_error!(&env, Error::Overflow));
        set_bumped(&env, &total_key, &total);

        let payment = Payment {
            device_hash: device_hash.clone(),
            asset: asset.clone(),
            amount,
            timestamp: env.ledger().timestamp(),
        };
        // Persistent, not temporary: an unclaimed payment has already left the
        // device balance, so letting it expire would strand the funds.
        set_bumped(
            &env,
            &DataKey::PendingPayment((merchant.clone(), asset.clone(), idx)),
            &payment,
        );

        AuthorizeEvent {
            device_hash,
            merchant,
            token: asset,
            amount,
        }
        .publish(&env);
    }

    /// Tap-to-pay straight to the recipient: the same checks and debit as
    /// `authorize`, then the card's token goes to `recipient` in the same
    /// transaction, with no `claim` step. Anyone can be the recipient; the
    /// card's policy (owner-signed cap, daily limit, expiry) is what bounds
    /// a payment. If the recipient can't hold the token (no trustline), the
    /// transfer fails and the whole call reverts, debit included.
    pub fn pay(
        env: Env,
        agent: Address,
        device_hash: BytesN<32>,
        recipient: Address,
        asset: Address,
        amount: i128,
        nonce: u64,
    ) {
        Self::debit_card(&env, &agent, &device_hash, &recipient, &asset, amount, nonce);
        soroban_sdk::token::Client::new(&env, &asset).transfer(&env.current_contract_address(), &recipient, &amount);
        PayEvent { device_hash, recipient, token: asset, amount }.publish(&env);
    }

    /// Pay out the merchant's oldest pending payments in `token`: at most
    /// `MAX_CLAIM_BATCH` per call, so a claim always fits in one transaction.
    /// When `pending_count` is still above zero afterwards, call again.
    /// Payments in other tokens sit in their own queues and are untouched.
    /// Panics `NothingToClaim` when the queue is empty.
    pub fn claim(env: Env, token: Address, merchant: Address) {
        merchant.require_auth();

        let queue = (merchant.clone(), token.clone());
        let head_key = DataKey::PendingHead(queue.clone());
        let tail_key = DataKey::PendingTail(queue.clone());
        let total_key = DataKey::PendingTotal(queue.clone());
        let head: u32 = env.storage().persistent().get(&head_key).unwrap_or(1);
        let tail: u32 = env.storage().persistent().get(&tail_key).unwrap_or(0);
        if head > tail {
            panic_with_error!(&env, Error::NothingToClaim);
        }
        let last = tail.min(head.saturating_add(MAX_CLAIM_BATCH - 1));

        let mut total: i128 = 0;
        for i in head..=last {
            let key = DataKey::PendingPayment((merchant.clone(), token.clone(), i));
            if let Some(payment) = env.storage().persistent().get::<_, Payment>(&key) {
                total = total
                    .checked_add(payment.amount)
                    .unwrap_or_else(|| panic_with_error!(&env, Error::Overflow));
                env.storage().persistent().remove(&key);
            }
        }
        if total == 0 {
            panic_with_error!(&env, Error::NothingToClaim);
        }

        if last == tail {
            // Queue drained: drop its bookkeeping; the next payment starts at 1.
            env.storage().persistent().remove(&head_key);
            env.storage().persistent().remove(&tail_key);
            env.storage().persistent().remove(&total_key);
        } else {
            set_bumped(&env, &head_key, &(last + 1));
            let left = read_i128(&env, &total_key).saturating_sub(total).max(0);
            set_bumped(&env, &total_key, &left);
        }
        bump_instance(&env);

        let token_client = soroban_sdk::token::Client::new(&env, &token);
        token_client.transfer(&env.current_contract_address(), &merchant, &total);

        ClaimEvent { merchant, token, total }.publish(&env);
    }

    /// Withdraw `amount` from the device's escrow to its escrow owner (the
    /// device owner recorded when it was funded), who must sign. Works after
    /// the device has been revoked, or even re-registered by someone else:
    /// the funds only ever go back to the owner who put them there.
    pub fn defund_escrow(
        env: Env,
        token: Address,
        device_hash: BytesN<32>,
        amount: i128,
    ) {
        let owner: Address = env
            .storage()
            .persistent()
            .get(&DataKey::EscrowOwner(device_hash.clone()))
            .unwrap_or_else(|| panic_with_error!(&env, Error::NotDeviceOwner));
        owner.require_auth();

        if amount <= 0 {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        Self::require_escrow_token(&env, &device_hash, &token);

        let balance_key = DataKey::EscrowBalance(device_hash.clone());
        let balance = read_i128(&env, &balance_key);
        if balance < amount {
            panic_with_error!(&env, Error::InsufficientBalance);
        }

        set_bumped(&env, &balance_key, &(balance - amount));
        bump_instance(&env);

        let token_client = soroban_sdk::token::Client::new(&env, &token);
        token_client.transfer(&env.current_contract_address(), &owner, &amount);

        DefundEvent { device_hash, token, owner, amount }.publish(&env);
    }

    /// Return a device's ENTIRE remaining escrow balance to its escrow owner
    /// once that owner's agent authorization has been revoked (or expired).
    ///
    /// Refuses with `AgentStillActive` while agent_registry still holds a live
    /// (unexpired) policy granted by the escrow owner for this device, so it
    /// cannot pull funds out from under a working agent. A policy granted by
    /// someone else (a later registrant of the hash) cannot spend this escrow
    /// and does not block the sweep. Returns 0 (and moves nothing) for an
    /// empty or never-funded escrow.
    pub fn sweep_on_revoke(env: Env, token: Address, device_hash: BytesN<32>) -> i128 {
        let owner: Address = match env
            .storage()
            .persistent()
            .get(&DataKey::EscrowOwner(device_hash.clone()))
        {
            Some(owner) => owner,
            None => return 0,
        };
        owner.require_auth();

        let agent_reg = agent_registry::Client::new(&env, &Self::agent_registry_id(&env));
        if let Ok(Ok(policy)) = agent_reg.try_get_policy(&device_hash) {
            if policy.owner == owner && agent_reg.is_auth(&device_hash, &policy.agent) {
                panic_with_error!(&env, Error::AgentStillActive);
            }
        }

        let balance_key = DataKey::EscrowBalance(device_hash.clone());
        let balance = read_i128(&env, &balance_key);
        if balance <= 0 {
            return 0;
        }
        Self::require_escrow_token(&env, &device_hash, &token);

        set_bumped(&env, &balance_key, &0i128);
        bump_instance(&env);

        let token_client = soroban_sdk::token::Client::new(&env, &token);
        token_client.transfer(&env.current_contract_address(), &owner, &balance);

        SweepEvent { device_hash, token, owner, balance }.publish(&env);

        balance
    }

    /// What `agent` can still spend for `device_hash` in the current window,
    /// with the window's start: `(remaining, window_start, window_ends)`.
    /// `remaining` is `-1` when the policy has no period cap, and never below 0
    /// otherwise.
    pub fn period_remaining(env: Env, device_hash: BytesN<32>, agent: Address) -> (i128, u64, u64) {
        let policy = agent_registry::Client::new(&env, &Self::agent_registry_id(&env)).get_policy(&device_hash);
        if policy.period_cap == 0 {
            return (-1, 0, 0);
        }
        let now = env.ledger().timestamp();
        match env
            .storage()
            .persistent()
            .get::<_, PeriodSpend>(&DataKey::PeriodSpend((device_hash, agent)))
        {
            Some(s) if now < s.window_start.saturating_add(policy.period_secs) => (
                policy.period_cap.saturating_sub(s.spent).max(0),
                s.window_start,
                s.window_start.saturating_add(policy.period_secs),
            ),
            _ => (policy.period_cap, now, now.saturating_add(policy.period_secs)),
        }
    }

    /// Token the device's escrow is held in, if it was ever funded.
    pub fn escrow_token(env: Env, device_hash: BytesN<32>) -> Option<Address> {
        env.storage()
            .persistent()
            .get(&DataKey::EscrowToken(device_hash))
    }

    /// The address that can withdraw the device's escrow (the device owner
    /// when it was funded), if it was ever funded.
    pub fn escrow_owner(env: Env, device_hash: BytesN<32>) -> Option<Address> {
        env.storage()
            .persistent()
            .get(&DataKey::EscrowOwner(device_hash))
    }

    pub fn balance_of(env: Env, device_hash: BytesN<32>) -> i128 {
        read_i128(&env, &DataKey::EscrowBalance(device_hash))
    }

    /// Sum of the merchant's pending (unclaimed) payments in `token`.
    pub fn pending_balance(env: Env, merchant: Address, token: Address) -> i128 {
        read_i128(&env, &DataKey::PendingTotal((merchant, token)))
    }

    /// How many payments in `token` are waiting for the merchant to claim.
    /// `claim` pays out at most `MAX_CLAIM_BATCH` per call.
    pub fn pending_count(env: Env, merchant: Address, token: Address) -> u32 {
        let queue = (merchant, token);
        let head: u32 = env.storage().persistent().get(&DataKey::PendingHead(queue.clone())).unwrap_or(1);
        let tail: u32 = env.storage().persistent().get(&DataKey::PendingTail(queue)).unwrap_or(0);
        tail.saturating_add(1).saturating_sub(head)
    }
}

impl PaymentEscrow {
    /// Every check a card payment must pass, then the debit from the card's
    /// escrow. Shared by `authorize` (pays into the merchant's pending
    /// queue) and `pay` (pays the recipient at once), so the two can never
    /// drift apart.
    fn debit_card(
        env: &Env,
        agent: &Address,
        device_hash: &BytesN<32>,
        merchant: &Address,
        asset: &Address,
        amount: i128,
        nonce: u64,
    ) {
        agent.require_auth();

        // Replay protection: each (device, agent) pair carries a strictly
        // increasing nonce. A replayed or stale request is rejected, and a
        // nonce too far ahead of the ledger clock (see MAX_NONCE_LEAD_MS) is
        // refused so the slot can't be pushed to u64::MAX and bricked.
        let nonce_key = DataKey::AuthNonce((device_hash.clone(), agent.clone()));
        let last_nonce: u64 = env.storage().persistent().get(&nonce_key).unwrap_or(0);
        if nonce <= last_nonce {
            panic_with_error!(env, Error::DuplicateAuth);
        }
        let max_nonce = env
            .ledger()
            .timestamp()
            .saturating_mul(1_000)
            .saturating_add(MAX_NONCE_LEAD_MS);
        if nonce > max_nonce {
            panic_with_error!(env, Error::NonceTooFar);
        }
        set_bumped(env, &nonce_key, &nonce);

        if *merchant == env.current_contract_address() {
            panic_with_error!(env, Error::InvalidRecipient);
        }

        // A revoked (or never registered) device cannot pay, even if an agent
        // policy for it is still on file.
        let owner = Self::device_owner(env, device_hash)
            .unwrap_or_else(|| panic_with_error!(env, Error::DeviceNotRegistered));

        // Enforce the FULL constrained-authorization policy in one call: the
        // agent must match, the asset must be the approved one, the amount must
        // be positive and within the cap, and the authorization must not have
        // expired. The agent_registry owns these rules; the escrow only asks.
        let reg = agent_registry::Client::new(env, &Self::agent_registry_id(env));
        if !reg.check_payment(device_hash, agent, asset, &amount) {
            panic_with_error!(env, Error::AgentNotAuthorized);
        }
        // The policy must have been granted by the device's current owner. A
        // policy left over from a previous owner of the tag cannot spend the
        // new owner's escrow.
        let policy = reg.get_policy(device_hash);
        if policy.owner != owner {
            panic_with_error!(env, Error::AgentNotAuthorized);
        }
        // And the escrow must belong to that same owner: funds a previous
        // owner left behind are theirs to withdraw, not the new owner's to spend.
        let escrow_owner: Option<Address> = env
            .storage()
            .persistent()
            .get(&DataKey::EscrowOwner(device_hash.clone()));
        if escrow_owner.is_some() && escrow_owner != Some(owner) {
            panic_with_error!(env, Error::NotDeviceOwner);
        }
        Self::require_escrow_token(env, device_hash, asset);

        // Period cap: a fixed window that restarts once `period_secs` have
        // passed since it began. Bounds what a stolen agent key can take in
        // many small payments.
        //
        // Known limit of a fixed (not sliding) window: spending the full cap
        // just before a window ends and again just after it restarts moves up
        // to 2x `period_cap` within a short time. The cap bounds spend per
        // window, not per any `period_secs` interval.
        if policy.period_cap > 0 {
            let now = env.ledger().timestamp();
            let spend_key = DataKey::PeriodSpend((device_hash.clone(), agent.clone()));
            let mut spend = env
                .storage()
                .persistent()
                .get::<_, PeriodSpend>(&spend_key)
                .unwrap_or(PeriodSpend { window_start: now, spent: 0 });
            if now >= spend.window_start.saturating_add(policy.period_secs) {
                spend = PeriodSpend { window_start: now, spent: 0 };
            }
            let spent = spend
                .spent
                .checked_add(amount)
                .unwrap_or_else(|| panic_with_error!(env, Error::Overflow));
            if spent > policy.period_cap {
                panic_with_error!(env, Error::PeriodCapExceeded);
            }
            spend.spent = spent;
            set_bumped(env, &spend_key, &spend);
        }

        let balance_key = DataKey::EscrowBalance(device_hash.clone());
        let balance = read_i128(env, &balance_key);
        if balance < amount {
            panic_with_error!(env, Error::InsufficientBalance);
        }
        set_bumped(env, &balance_key, &(balance - amount));
        bump_instance(env);
    }

    fn agent_registry_id(env: &Env) -> Address {
        env.storage()
            .instance()
            .get(&DataKey::AgentRegistry)
            .unwrap_or_else(|| panic_with_error!(env, Error::AgentNotAuthorized))
    }

    /// Owner of `device_hash` in device_registry, or None if it is not registered.
    fn device_owner(env: &Env, device_hash: &BytesN<32>) -> Option<Address> {
        let device_registry_id: Address = env
            .storage()
            .instance()
            .get(&DataKey::DeviceRegistry)
            .unwrap_or_else(|| panic_with_error!(env, Error::DeviceNotRegistered));
        match device_registry::Client::new(env, &device_registry_id).try_get_owner(device_hash) {
            Ok(Ok(owner)) => Some(owner),
            _ => None,
        }
    }

    /// Panic `InvalidAsset` unless `token` is the token the device's escrow is held in.
    fn require_escrow_token(env: &Env, device_hash: &BytesN<32>, token: &Address) {
        let held: Option<Address> = env
            .storage()
            .persistent()
            .get(&DataKey::EscrowToken(device_hash.clone()));
        if held.as_ref() != Some(token) {
            panic_with_error!(env, Error::InvalidAsset);
        }
    }
}

fn read_i128(env: &Env, key: &DataKey) -> i128 {
    env.storage().persistent().get::<_, i128>(key).unwrap_or(0)
}

fn set_bumped<V: IntoVal<Env, Val>>(env: &Env, key: &DataKey, value: &V) {
    env.storage().persistent().set(key, value);
    env.storage().persistent().extend_ttl(key, BUMP_THRESHOLD, BUMP_TO);
}

fn bump_instance(env: &Env) {
    env.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
}
