//! Turn real time into ledgers without assuming how long a ledger takes.
//!
//! Many contracts hold a line like `const DAY_IN_LEDGERS: u32 = 17280`. That is
//! one day only while a ledger takes 5 seconds. This crate has two tools for
//! code that wants to stop assuming it:
//!
//! * [`Deadline`] for rules people feel (locks, votes, auctions). It uses the
//!   ledger timestamp, so ledger speed does not matter at all.
//! * [`Pace`] for storage life, where the host only accepts a ledger count. It
//!   measures the real speed from two points the contract has seen itself, so it
//!   needs no oracle and no admin.
#![no_std]

use soroban_sdk::{contracttype, Env};

pub const MINUTE: u64 = 60;
pub const HOUR: u64 = 60 * MINUTE;
pub const DAY: u64 = 24 * HOUR;

/// The speed used before anything has been measured: 5 seconds per ledger, the
/// target close time on Stellar when this was written.
pub const DEFAULT_PACE: Pace = Pace {
    ledgers: 1,
    seconds: 5,
};

/// A moment in real time. Compare it with the ledger timestamp, never with the
/// ledger number.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Deadline {
    pub at: u64,
}

impl Deadline {
    /// `seconds` from now.
    pub fn after(env: &Env, seconds: u64) -> Self {
        Deadline {
            at: env.ledger().timestamp().saturating_add(seconds),
        }
    }

    pub fn has_passed(&self, env: &Env) -> bool {
        env.ledger().timestamp() >= self.at
    }

    pub fn seconds_left(&self, env: &Env) -> u64 {
        self.at.saturating_sub(env.ledger().timestamp())
    }
}

/// A ledger number together with the time that ledger closed.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Checkpoint {
    pub ledger: u32,
    pub time: u64,
}

impl Checkpoint {
    pub fn now(env: &Env) -> Self {
        Checkpoint {
            ledger: env.ledger().sequence(),
            time: env.ledger().timestamp(),
        }
    }
}

/// How fast ledgers close: `ledgers` closed in `seconds`.
///
/// Measure over the last few days, not since the contract was deployed. After
/// 180 days at 5 seconds and 7 days at 2.5, the average since the deploy is
/// still 4.8 seconds, and "30 days" would last 15.6.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Pace {
    pub ledgers: u32,
    pub seconds: u64,
}

impl Pace {
    /// The speed between two checkpoints. `None` when they are too close to say
    /// anything: ledgers can share the same whole second since Protocol 30.
    pub fn between(from: &Checkpoint, to: &Checkpoint) -> Option<Self> {
        let ledgers = to.ledger.checked_sub(from.ledger)?;
        let seconds = to.time.checked_sub(from.time)?;
        if ledgers == 0 || seconds == 0 {
            return None;
        }
        Some(Pace { ledgers, seconds })
    }

    /// Ledgers needed to cover `seconds`, rounded up, so that storage never ends
    /// before the time you asked for.
    pub fn ledgers_for(&self, seconds: u64) -> u32 {
        let n = (seconds as u128 * self.ledgers as u128).div_ceil(self.seconds.max(1) as u128);
        u32::try_from(n).unwrap_or(u32::MAX)
    }

    /// The same for `extend_ttl`, but never more than the network allows. Asking
    /// for more makes the call fail for temporary data.
    pub fn storage_life(&self, env: &Env, seconds: u64) -> u32 {
        self.ledgers_for(seconds).min(env.storage().max_ttl())
    }

    /// Real seconds that `ledgers` take, rounded down.
    pub fn seconds_for(&self, ledgers: u32) -> u64 {
        let n = ledgers as u128 * self.seconds as u128 / self.ledgers.max(1) as u128;
        u64::try_from(n).unwrap_or(u64::MAX)
    }

    /// Average milliseconds per ledger.
    pub fn millis_per_ledger(&self) -> u32 {
        let n = self.seconds as u128 * 1000 / self.ledgers.max(1) as u128;
        u32::try_from(n).unwrap_or(u32::MAX)
    }
}

#[cfg(test)]
mod test;
