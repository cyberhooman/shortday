//! A shared on-chain measure of how long a Stellar ledger really takes.
//!
//! Anyone can call `tick`. It writes down the current ledger number and its
//! close time, both read from the network itself, so a caller cannot lie and
//! there is no admin and no oracle. Other contracts then ask `ledgers_for(30
//! days)` instead of multiplying by 17,280.
#![no_std]

use ledger_time::{Checkpoint, Pace, DAY, DEFAULT_PACE};
use soroban_sdk::{contract, contracterror, contractevent, contractimpl, contracttype, Env, Vec};

/// The clock keeps its own storage alive for this long, using its own measure.
const KEEP_ALIVE: u64 = 90 * DAY;
/// Extend only once a tenth of that has been used up.
const KEEP_ALIVE_SLACK: u64 = 9 * DAY;

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// The last checkpoint is too recent to add another.
    TooSoon = 1,
    /// `slots` must be between 2 and 64, and `min_gap` at least 10 seconds.
    BadConfig = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    /// Least number of seconds between two checkpoints.
    pub min_gap: u64,
    /// How many checkpoints to keep. The oldest one is dropped first.
    pub slots: u32,
}

#[contracttype]
enum Key {
    Config,
    Points,
}

#[contractevent(topics = ["tick"])]
pub struct Tick {
    pub ledger: u32,
    pub time: u64,
    pub millis_per_ledger: u32,
}

#[contract]
pub struct LedgerClock;

#[contractimpl]
impl LedgerClock {
    /// The deploy itself is the first checkpoint. The measured window is about
    /// `min_gap * slots` seconds long. With a gap of one day and 8 slots, a new
    /// ledger speed is fully known after 8 days. A gap of seconds makes the
    /// window so short that one slow ledger changes the answer.
    pub fn __constructor(env: Env, min_gap: u64, slots: u32) -> Result<(), Error> {
        if min_gap < 10 || !(2..=64).contains(&slots) {
            return Err(Error::BadConfig);
        }
        let store = env.storage().instance();
        store.set(&Key::Config, &Config { min_gap, slots });
        store.set(
            &Key::Points,
            &Vec::from_array(&env, [Checkpoint::now(&env)]),
        );
        Ok(())
    }

    /// Record the current ledger and its close time. Anyone can call this.
    pub fn tick(env: Env) -> Result<Checkpoint, Error> {
        let config = Self::config(env.clone());
        let mut points = Self::checkpoints(env.clone());
        let now = Checkpoint::now(&env);
        if let Some(last) = points.last() {
            if now.time < last.time.saturating_add(config.min_gap) {
                return Err(Error::TooSoon);
            }
        }
        if points.len() >= config.slots {
            points.pop_front();
        }
        points.push_back(now);
        env.storage().instance().set(&Key::Points, &points);

        let pace = Self::pace(env.clone());
        env.storage().instance().extend_ttl(
            pace.storage_life(&env, KEEP_ALIVE - KEEP_ALIVE_SLACK),
            pace.storage_life(&env, KEEP_ALIVE),
        );
        Tick {
            ledger: now.ledger,
            time: now.time,
            millis_per_ledger: pace.millis_per_ledger(),
        }
        .publish(&env);
        Ok(now)
    }

    /// The measured speed, from the oldest checkpoint kept until this ledger.
    /// Before there is anything to measure it is 5 seconds per ledger.
    pub fn pace(env: Env) -> Pace {
        Self::checkpoints(env.clone())
            .first()
            .and_then(|oldest| Pace::between(&oldest, &Checkpoint::now(&env)))
            .unwrap_or(DEFAULT_PACE)
    }

    /// Average milliseconds per ledger.
    pub fn millis_per_ledger(env: Env) -> u32 {
        Self::pace(env).millis_per_ledger()
    }

    /// Ledgers needed to cover `seconds` of real time, rounded up.
    pub fn ledgers_for(env: Env, seconds: u64) -> u32 {
        Self::pace(env).ledgers_for(seconds)
    }

    /// Real seconds that `ledgers` take, rounded down.
    pub fn seconds_for(env: Env, ledgers: u32) -> u64 {
        Self::pace(env).seconds_for(ledgers)
    }

    pub fn checkpoints(env: Env) -> Vec<Checkpoint> {
        env.storage()
            .instance()
            .get(&Key::Points)
            .unwrap_or(Vec::new(&env))
    }

    pub fn config(env: Env) -> Config {
        env.storage()
            .instance()
            .get(&Key::Config)
            .unwrap_or(Config {
                min_gap: DAY,
                slots: 8,
            })
    }
}

#[cfg(test)]
mod test;
