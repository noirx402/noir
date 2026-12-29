#![no_std]
use soroban_sdk::{contract, contractevent, contractimpl, contracttype, contracterror, panic_with_error, Address, BytesN, Env};

/// TTL policy (in ledgers, ~5 s each): entries this contract writes or relies
/// on are bumped to ~30 days whenever they drop below ~29 days, so a device
/// record or the contract instance never silently expires and gets archived.
const DAY_IN_LEDGERS: u32 = 17_280;
const BUMP_TO: u32 = 30 * DAY_IN_LEDGERS;
const BUMP_THRESHOLD: u32 = BUMP_TO - DAY_IN_LEDGERS;

#[contracttype]
pub enum DataKey {
    Admin,
    WalletDeviceCount(Address),
    WalletDeviceByIndex(Address, u32),
    Device(BytesN<32>),
    /// The tag's hardware profile (Sprint 2). Kept apart from DeviceInfo so
    /// the record payment_escrow and agent_registry read is unchanged.
    Profile(BytesN<32>),
}

/// Tag models the registry knows (`TagProfile.model`).
pub const TAG_UNKNOWN: u32 = 0;
pub const TAG_NTAG213: u32 = 1;
pub const TAG_NTAG215: u32 = 2;
pub const TAG_NTAG216: u32 = 3;
pub const TAG_NTAG424_DNA: u32 = 4;

/// What kind of tag a device hash belongs to, recorded at registration.
/// `sun` is true when the tag was set up to prove every tap with an NTAG 424
/// DNA Secure Unique NFC (SUN) message; only an NTAG 424 DNA can do that.
/// The registry only records this: the SUN check itself runs off-chain, on
/// the owner's phone, which holds the tag keys.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TagProfile {
    pub model: u32,
    pub sun: bool,
}

#[contracttype]
pub struct DeviceInfo {
    pub owner: Address,
    pub agent: Address,
    pub status: u32,
    pub created_at: u64,
}

/// Emitted when a device is registered. Topics: ("register", device_hash).
#[contractevent(topics = ["register"], data_format = "single-value")]
pub struct RegisterEvent {
    #[topic]
    pub device_hash: BytesN<32>,
    pub agent: Address,
}

/// Emitted when a device's hardware profile is recorded or changed.
/// Topics: ("profile", device_hash).
#[contractevent(topics = ["profile"], data_format = "single-value")]
pub struct ProfileEvent {
    #[topic]
    pub device_hash: BytesN<32>,
    pub profile: TagProfile,
}

/// Emitted when a device is revoked. Topics: ("revoke", device_hash).
#[contractevent(topics = ["revoke"])]
pub struct RevokeEvent {
    #[topic]
    pub device_hash: BytesN<32>,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    DeviceNotFound = 2,
    NotOwner = 3,
    AlreadyRegistered = 4,
    /// Unknown tag model, or `sun` set on a tag that isn't an NTAG 424 DNA.
    InvalidProfile = 5,
}

#[contract]
pub struct DeviceRegistry;

#[contractimpl]
impl DeviceRegistry {
    pub fn initialize(env: Env, admin: Address) {
        admin.require_auth();
        let storage = env.storage().instance();
        if storage.has(&DataKey::Admin) {
            panic_with_error!(&env, Error::AlreadyInitialized);
        }
        storage.set(&DataKey::Admin, &admin);
        bump_instance(&env);
    }

    pub fn register(env: Env, wallet: Address, device_hash: BytesN<32>, agent: Address) {
        wallet.require_auth();
        register_device(&env, &wallet, &device_hash, &agent);
    }

    /// `register` plus the tag's hardware profile, in one transaction.
    pub fn register_with_profile(env: Env, wallet: Address, device_hash: BytesN<32>, agent: Address, profile: TagProfile) {
        wallet.require_auth();
        check_profile(&env, &profile);
        register_device(&env, &wallet, &device_hash, &agent);
        store_profile(&env, &device_hash, &profile);
    }

    /// Records or changes the profile of a device the wallet owns, e.g. after
    /// setting an NTAG 424 DNA up for SUN, or for a tag registered before
    /// profiles existed.
    pub fn set_profile(env: Env, wallet: Address, device_hash: BytesN<32>, profile: TagProfile) {
        wallet.require_auth();
        check_profile(&env, &profile);
        let info: DeviceInfo = env.storage().persistent()
            .get(&DataKey::Device(device_hash.clone()))
            .unwrap_or_else(|| panic_with_error!(&env, Error::DeviceNotFound));
        if info.owner != wallet {
            panic_with_error!(&env, Error::NotOwner);
        }
        store_profile(&env, &device_hash, &profile);
        bump_instance(&env);
    }

    /// The device's profile. A registered device with none recorded reads as
    /// unknown, without SUN. Panics with DeviceNotFound when unregistered.
    pub fn get_profile(env: Env, device_hash: BytesN<32>) -> TagProfile {
        if !env.storage().persistent().has(&DataKey::Device(device_hash.clone())) {
            panic_with_error!(&env, Error::DeviceNotFound);
        }
        env.storage().persistent()
            .get(&DataKey::Profile(device_hash))
            .unwrap_or(TagProfile { model: TAG_UNKNOWN, sun: false })
    }
}

fn register_device(env: &Env, wallet: &Address, device_hash: &BytesN<32>, agent: &Address) {
    let device_key = DataKey::Device(device_hash.clone());
    if env.storage().persistent().has(&device_key) {
        panic_with_error!(env, Error::AlreadyRegistered);
    }

    let info = DeviceInfo {
        owner: wallet.clone(),
        agent: agent.clone(),
        status: 0,
        created_at: env.ledger().timestamp(),
    };
    env.storage().persistent().set(&device_key, &info);
    bump(env, &device_key);

    let count_key = DataKey::WalletDeviceCount(wallet.clone());
    let count: u32 = env.storage().persistent().get(&count_key).unwrap_or(0);
    let slot_key = DataKey::WalletDeviceByIndex(wallet.clone(), count);
    env.storage().persistent().set(&slot_key, device_hash);
    bump(env, &slot_key);
    env.storage().persistent().set(&count_key, &(count + 1));
    bump(env, &count_key);
    bump_instance(env);

    RegisterEvent { device_hash: device_hash.clone(), agent: agent.clone() }.publish(env);
}

#[contractimpl]
impl DeviceRegistry {
    pub fn revoke(env: Env, wallet: Address, device_hash: BytesN<32>) {
        wallet.require_auth();

        let device_key = DataKey::Device(device_hash.clone());
        let info: DeviceInfo = env.storage().persistent()
            .get(&device_key)
            .unwrap_or_else(|| panic_with_error!(&env, Error::DeviceNotFound));

        if info.owner != wallet {
            panic_with_error!(&env, Error::NotOwner);
        }

        // Fully remove the device so it can be registered again. A soft status
        // flag would leave the entry behind and block re-registration with
        // Error::AlreadyRegistered.

        // Compaction: walk the wallet's index list, drop the released slot, and
        // shift the remaining entries so the list stays dense.
        let count_key = DataKey::WalletDeviceCount(wallet.clone());
        let count: u32 = env.storage().persistent().get(&count_key).unwrap_or(0);

        let mut released: i64 = -1;
        for i in 0..count {
            let slot_key = DataKey::WalletDeviceByIndex(wallet.clone(), i);
            let stored: BytesN<32> = env.storage().persistent()
                .get(&slot_key)
                .unwrap_or_else(|| panic_with_error!(&env, Error::DeviceNotFound));
            if stored == device_hash {
                released = i as i64;
            }
        }

        if released >= 0 {
            let released = released as u32;
            for i in released..count {
                let from = DataKey::WalletDeviceByIndex(wallet.clone(), i + 1);
                if env.storage().persistent().has(&from) {
                    let next: BytesN<32> = env.storage().persistent().get::<_, BytesN<32>>(&from)
                        .unwrap_or_else(|| panic_with_error!(&env, Error::DeviceNotFound));
                    let to = DataKey::WalletDeviceByIndex(wallet.clone(), i);
                    env.storage().persistent().set(&to, &next);
                    bump(&env, &to);
                    env.storage().persistent().remove(&from);
                }
            }
            env.storage().persistent().set(&count_key, &(count - 1));
            bump(&env, &count_key);
        }

        // NOTE: payment_escrow may still hold a balance for this hash. The
        // escrow records the owner who funded it and only ever pays that
        // owner back, so re-registering the hash cannot take those funds.
        env.storage().persistent().remove(&device_key);
        env.storage().persistent().remove(&DataKey::Profile(device_hash.clone()));
        bump_instance(&env);

        RevokeEvent { device_hash }.publish(&env);
    }

    pub fn get_device(env: Env, device_hash: BytesN<32>) -> DeviceInfo {
        env.storage().persistent()
            .get(&DataKey::Device(device_hash.clone()))
            .unwrap_or_else(|| panic_with_error!(&env, Error::DeviceNotFound))
    }

    pub fn wallet_device_count(env: Env, wallet: Address) -> u32 {
        env.storage().persistent()
            .get(&DataKey::WalletDeviceCount(wallet))
            .unwrap_or(0)
    }

    pub fn wallet_device_at(env: Env, wallet: Address, index: u32) -> BytesN<32> {
        env.storage().persistent()
            .get(&DataKey::WalletDeviceByIndex(wallet, index))
            .unwrap_or_else(|| panic_with_error!(&env, Error::DeviceNotFound))
    }

    pub fn is_authorized(env: Env, device_hash: BytesN<32>, agent: Address) -> bool {
        env.storage().persistent()
            .get::<_, DeviceInfo>(&DataKey::Device(device_hash.clone()))
            .map(|info| info.agent == agent && info.status == 0)
            .unwrap_or(false)
    }

    pub fn get_agent(env: Env, device_hash: BytesN<32>) -> Address {
        let info: DeviceInfo = env.storage().persistent()
            .get(&DataKey::Device(device_hash.clone()))
            .unwrap_or_else(|| panic_with_error!(&env, Error::DeviceNotFound));
        info.agent
    }

    pub fn get_owner(env: Env, device_hash: BytesN<32>) -> Address {
        let info: DeviceInfo = env.storage().persistent()
            .get(&DataKey::Device(device_hash.clone()))
            .unwrap_or_else(|| panic_with_error!(&env, Error::DeviceNotFound));
        info.owner
    }
}

fn check_profile(env: &Env, profile: &TagProfile) {
    if profile.model > TAG_NTAG424_DNA || (profile.sun && profile.model != TAG_NTAG424_DNA) {
        panic_with_error!(env, Error::InvalidProfile);
    }
}

fn store_profile(env: &Env, device_hash: &BytesN<32>, profile: &TagProfile) {
    let key = DataKey::Profile(device_hash.clone());
    env.storage().persistent().set(&key, profile);
    bump(env, &key);
    ProfileEvent { device_hash: device_hash.clone(), profile: profile.clone() }.publish(env);
}

fn bump_instance(env: &Env) {
    env.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
}

fn bump(env: &Env, key: &DataKey) {
    env.storage().persistent().extend_ttl(key, BUMP_THRESHOLD, BUMP_TO);
}
