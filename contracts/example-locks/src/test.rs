extern crate std;

use super::*;
use soroban_sdk::testutils::Ledger;

/// Days after `start` on which each lock opens, at a given ledger speed.
fn opening_days(millis_per_ledger: u64) -> (u64, u64) {
    let env = Env::default();
    env.ledger().set_sequence_number(1_000_000);
    env.ledger().set_timestamp(1_800_000_000);
    env.ledger().set_min_persistent_entry_ttl(5_000_000);
    env.ledger().set_max_entry_ttl(6_000_000);
    let id = env.register(ExampleLocks, ());
    let locks = ExampleLocksClient::new(&env, &id);
    locks.start();
    let (mut by_ledger, mut by_time) = (0, 0);
    for day in 1..=60u64 {
        env.ledger().set_timestamp(1_800_000_000 + day * DAY);
        env.ledger()
            .set_sequence_number(1_000_000 + (day * DAY * 1000 / millis_per_ledger) as u32);
        if by_ledger == 0 && locks.open_by_ledger() {
            by_ledger = day;
        }
        if by_time == 0 && locks.open_by_time() {
            by_time = day;
        }
    }
    (by_ledger, by_time)
}

#[test]
fn both_locks_agree_at_five_seconds() {
    assert_eq!(opening_days(5_000), (30, 30));
}

#[test]
fn the_ledger_lock_opens_on_day_24_at_four_seconds() {
    assert_eq!(opening_days(4_000), (24, 30));
}

#[test]
fn the_ledger_lock_opens_on_day_15_at_two_and_a_half_seconds() {
    assert_eq!(opening_days(2_500), (15, 30));
}
