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

        let device_key = DataKey::Device(device_hash.clone());
        if env.storage().persistent().has(&device_key) {
            panic_with_error!(&env, Error::AlreadyRegistered);
        }

        let ledger = env.ledger();
        let info = DeviceInfo {
            owner: wallet.clone(),
            agent: agent.clone(),
            status: 0,
            created_at: ledger.timestamp(),
        };
        env.storage().persistent().set(&device_key, &info);
        bump(&env, &device_key);

        let count_key = DataKey::WalletDeviceCount(wallet.clone());
        let count: u32 = env.storage().persistent().get(&count_key).unwrap_or(0);
        let slot_key = DataKey::WalletDeviceByIndex(wallet.clone(), count);
        env.storage().persistent().set(&slot_key, &device_hash.clone());
        bump(&env, &slot_key);
        env.storage().persistent().set(&count_key, &(count + 1));
        bump(&env, &count_key);
        bump_instance(&env);

        RegisterEvent { device_hash, agent }.publish(&env);
    }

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

fn bump_instance(env: &Env) {
    env.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
}

fn bump(env: &Env, key: &DataKey) {
    env.storage().persistent().extend_ttl(key, BUMP_THRESHOLD, BUMP_TO);
}
