//! Known answers for testing the scanner. Every function holds one time rule,
//! written the way real contracts write it, and `test/analyze.test.ts` lists
//! what the scanner must say about each. Never deploy this.
#![no_std]

use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, token, vec, Address, Env, IntoVal,
};

const DAY: u32 = 17_280;
const BUMP: u32 = 30 * DAY;
const LOW: u32 = BUMP - DAY;

#[contracttype]
#[derive(Clone)]
pub enum Key {
    Start,
    Until,
    Length,
    Total(Address),
}

fn load(env: &Env, key: Key) -> u32 {
    env.storage().persistent().get(&key).unwrap_or(0)
}

#[inline(never)]
fn bump_helper(env: &Env, key: &Key, days: u32) {
    env.storage()
        .persistent()
        .extend_ttl(key, days * DAY - DAY, days * DAY);
}

#[contract]
pub struct Fixtures;

#[contractimpl]
impl Fixtures {
    // Storage life.
    pub fn ttl_instance(env: Env) {
        env.storage().instance().extend_ttl(LOW, BUMP);
    }
    pub fn ttl_persistent(env: Env) {
        env.storage()
            .persistent()
            .extend_ttl(&Key::Start, LOW, BUMP);
    }
    pub fn ttl_temporary(env: Env) {
        env.storage()
            .temporary()
            .extend_ttl(&Key::Start, DAY, 7 * DAY);
    }
    /// The length only shows up at the call, one function further up.
    pub fn ttl_through_helper(env: Env, who: Address) {
        bump_helper(&env, &Key::Start, 45);
        bump_helper(&env, &Key::Total(who), 90);
    }
    /// As long as the network allows. Nothing is assumed here.
    pub fn ttl_max(env: Env) {
        let max = env.storage().max_ttl();
        env.storage().instance().extend_ttl(max, max);
    }

    /// A fixed length, but never more than the network allows.
    pub fn ttl_capped(env: Env) {
        let days = env.storage().max_ttl().min(60 * DAY);
        env.storage()
            .persistent()
            .extend_ttl(&Key::Start, days, days);
    }
    /// A year, but the network gives 180 days at most.
    pub fn ttl_over_max(env: Env) {
        env.storage()
            .persistent()
            .extend_ttl(&Key::Start, 365 * DAY, 365 * DAY);
    }
    /// Real time turned into ledgers at 5 seconds each.
    pub fn ttl_converted(env: Env, until: u64) {
        let ledgers = ((until - env.ledger().timestamp()) / 5) as u32;
        env.storage()
            .persistent()
            .extend_ttl(&Key::Start, ledgers, ledgers);
    }

    // The ledger number used as a clock.
    pub fn clock_deadline(env: Env) {
        let until = env.ledger().sequence() + 14 * DAY;
        env.storage().persistent().set(&Key::Until, &until);
    }
    pub fn clock_elapsed(env: Env) -> bool {
        env.ledger().sequence() - load(&env, Key::Start) >= DAY
    }
    pub fn clock_added_to_stored(env: Env) -> bool {
        load(&env, Key::Start) + 3 * DAY <= env.ledger().sequence()
    }
    /// The same, the way careful people write it.
    pub fn clock_saturating(env: Env) -> bool {
        load(&env, Key::Start).saturating_add(3 * DAY) <= env.ledger().sequence()
    }
    /// The caller picks the length, between 1 and 14 days.
    pub fn clock_range(env: Env, until: u32) {
        let length = until - env.ledger().sequence();
        if !(DAY..=14 * DAY).contains(&length) {
            panic!();
        }
        env.storage().persistent().set(&Key::Until, &until);
    }
    /// Vesting: an amount that is paid out over 30 days.
    pub fn clock_vesting(env: Env, total: i128) -> i128 {
        let passed = env.ledger().sequence() - load(&env, Key::Start);
        total * passed as i128 / (30 * DAY) as i128
    }
    pub fn clock_epoch(env: Env) -> u32 {
        env.ledger().sequence() / DAY
    }
    pub fn clock_rate(env: Env) -> i128 {
        let passed = env.ledger().sequence() - load(&env, Key::Start);
        passed as i128 * 50_000
    }
    pub fn clock_variable(env: Env) -> bool {
        env.ledger().sequence() > load(&env, Key::Until)
    }
    pub fn clock_length_in_storage(env: Env) -> u32 {
        env.ledger().sequence() + load(&env, Key::Length)
    }
    pub fn approval_rounded(env: Env, token: Address, spender: Address) {
        let until = (env.ledger().sequence() / 100_000 + 1) * 100_000;
        token::Client::new(&env, &token).approve(
            &env.current_contract_address(),
            &spender,
            &1,
            &until,
        );
    }

    /// The token standard only takes a ledger number here, so this is not a
    /// clock that a timestamp could replace.
    pub fn approval_deadline(env: Env, token: Address, spender: Address) {
        let until = env.ledger().sequence() + 120 * DAY;
        token::Client::new(&env, &token).approve(
            &env.current_contract_address(),
            &spender,
            &1,
            &until,
        );
    }
    /// The same number is an approval and also a deadline of our own.
    pub fn approval_and_deadline(env: Env, token: Address, spender: Address) {
        let until = env.ledger().sequence() + 20 * DAY;
        env.storage().persistent().set(&Key::Until, &until);
        token::Client::new(&env, &token).approve(
            &env.current_contract_address(),
            &spender,
            &1,
            &until,
        );
    }
    /// A deadline for another contract that is not a token approval.
    pub fn clock_for_another_contract(env: Env, other: Address) {
        let until = env.ledger().sequence() + 10 * DAY;
        env.invoke_contract::<()>(
            &other,
            &symbol_short!("lock"),
            vec![&env, until.into_val(&env)],
        );
    }

    // Nothing to report.
    /// Keeps storage until a real deadline. The 30 days only skip needless work.
    pub fn safe_storage_until(env: Env, until: u32) {
        let left = until.saturating_sub(env.ledger().sequence());
        if left > 30 * DAY {
            env.storage()
                .persistent()
                .extend_ttl(&Key::Until, left, left);
        }
    }
    /// The compiler checks that `left + 720` is not too large. Not a rule.
    pub fn safe_storage_margin(env: Env, until: u32) {
        let left = until - env.ledger().sequence();
        env.storage()
            .persistent()
            .extend_ttl(&Key::Until, left + 720, left + 720);
    }
    pub fn safe_timestamp(env: Env) -> bool {
        env.ledger().timestamp() >= load(&env, Key::Until) as u64 + 86_400
    }
    /// 17 days in seconds is also 85 days of 5 second ledgers. It is no hint.
    pub fn safe_seconds(env: Env) -> u64 {
        env.ledger().timestamp() + 17 * 86_400
    }
    pub fn safe_seconds_passed(env: Env) -> bool {
        env.ledger().timestamp() - load(&env, Key::Start) as u64 > 42 * 86_400
    }
    pub fn safe_same_ledger(env: Env) -> bool {
        env.ledger().sequence() == load(&env, Key::Start)
    }
    pub fn safe_amount(env: Env) -> u32 {
        load(&env, Key::Length) + 17_280
    }

    // Lengths that are in the code, but far from the ledger number.
    /// Saves a length that another function uses later.
    pub fn hint_default(env: Env) {
        env.storage().persistent().set(&Key::Length, &(40 * DAY));
    }
    /// Checks a length that the caller picks.
    pub fn hint_limit(env: Env, length: u32) {
        assert!(length <= 7 * DAY);
        env.storage().persistent().set(&Key::Length, &length);
    }
    /// Picks one of three lengths.
    pub fn hint_choice(env: Env, tier: u32) -> u32 {
        let days = [30 * DAY, 90 * DAY, 180 * DAY];
        env.ledger().sequence() + days[tier as usize % 3]
    }
}
