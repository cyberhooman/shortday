//! The same 30 day lock written twice, so the difference can be seen on chain
//! and in the scanner. It holds no money. Do not use it as a vault.
#![no_std]

use ledger_time::{Deadline, DAY};
use soroban_sdk::{contract, contractimpl, contracttype, Env};

/// The line this project is about. It is right only at 5 seconds per ledger.
const DAY_IN_LEDGERS: u32 = 17_280;

#[contracttype]
enum Key {
    LedgerLock,
    TimeLock,
}

#[contract]
pub struct ExampleLocks;

#[contractimpl]
impl ExampleLocks {
    /// Start both locks now.
    pub fn start(env: Env) {
        let store = env.storage().instance();
        store.set(
            &Key::LedgerLock,
            &(env.ledger().sequence() + 30 * DAY_IN_LEDGERS),
        );
        store.set(&Key::TimeLock, &Deadline::after(&env, 30 * DAY));
        store.extend_ttl(30 * DAY_IN_LEDGERS, 60 * DAY_IN_LEDGERS);
    }

    /// The common way: compare ledger numbers.
    pub fn open_by_ledger(env: Env) -> bool {
        let at: Option<u32> = env.storage().instance().get(&Key::LedgerLock);
        at.is_some_and(|at| env.ledger().sequence() >= at)
    }

    /// The fixed way: compare real time.
    pub fn open_by_time(env: Env) -> bool {
        let at: Option<Deadline> = env.storage().instance().get(&Key::TimeLock);
        at.is_some_and(|at| at.has_passed(&env))
    }
}

#[cfg(test)]
mod test;
