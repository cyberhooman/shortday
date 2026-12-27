extern crate std;

use super::*;
use ledger_time::HOUR;
use soroban_sdk::testutils::{storage::Instance as _, Events as _, Ledger};

/// Let `ledgers` ledgers go by at `millis` each.
fn run(env: &Env, ledgers: u32, millis: u64) {
    let l = env.ledger().get();
    env.ledger()
        .set_sequence_number(l.sequence_number + ledgers);
    env.ledger()
        .set_timestamp(l.timestamp + ledgers as u64 * millis / 1000);
}

fn setup(min_gap: u64, slots: u32) -> (Env, LedgerClockClient<'static>) {
    let env = Env::default();
    env.ledger().set_sequence_number(1_000_000);
    env.ledger().set_timestamp(1_800_000_000);
    env.ledger().set_min_persistent_entry_ttl(4_000_000);
    env.ledger().set_max_entry_ttl(6_000_000);
    let id = env.register(LedgerClock, (min_gap, slots));
    let client = LedgerClockClient::new(&env, &id);
    (env, client)
}

#[test]
fn assumes_five_seconds_until_it_can_measure() {
    let (_env, clock) = setup(HOUR, 8);
    assert_eq!(clock.millis_per_ledger(), 5_000);
    assert_eq!(clock.ledgers_for(&DAY), 17_280);
}

#[test]
fn measures_without_any_tick_after_deploy() {
    let (env, clock) = setup(HOUR, 8);
    run(&env, 1_000, 2_500);
    assert_eq!(clock.millis_per_ledger(), 2_500);
    assert_eq!(clock.ledgers_for(&DAY), 34_560);
    assert_eq!(clock.seconds_for(&17_280), DAY / 2);
}

#[test]
fn follows_the_network_when_it_speeds_up() {
    let (env, clock) = setup(DAY, 4);
    for _ in 0..6 {
        run(&env, 17_280, 5_000);
        clock.tick();
    }
    assert_eq!(clock.millis_per_ledger(), 5_000);
    // The network halves its close time. After the window has rolled over, the
    // clock only knows the new speed.
    for _ in 0..4 {
        run(&env, 34_560, 2_500);
        clock.tick();
    }
    assert_eq!(clock.millis_per_ledger(), 2_500);
    assert_eq!(clock.checkpoints().len(), 4);
}

#[test]
fn refuses_ticks_that_come_too_soon() {
    let (env, clock) = setup(HOUR, 8);
    run(&env, 10, 5_000);
    assert_eq!(clock.try_tick(), Err(Ok(Error::TooSoon)));
    run(&env, 710, 5_000);
    let point = clock.tick();
    assert_eq!(point.ledger, 1_000_720);
    assert_eq!(clock.checkpoints().len(), 2);
}

#[test]
fn a_flood_of_ticks_cannot_shrink_the_window() {
    let (env, clock) = setup(HOUR, 3);
    for _ in 0..50 {
        run(&env, 60, 5_000); // five minutes each
        let _ = clock.try_tick();
    }
    let points = clock.checkpoints();
    let first = points.first().unwrap();
    let last = points.last().unwrap();
    assert!(last.time - first.time >= 2 * HOUR);
}

#[test]
fn keeps_itself_alive_in_real_days() {
    let (env, clock) = setup(DAY, 4);
    env.ledger().set_min_persistent_entry_ttl(100);
    for _ in 0..5 {
        run(&env, 34_560, 2_500);
        clock.tick();
    }
    let ttl = env.as_contract(&clock.address, || env.storage().instance().get_ttl());
    // 90 real days at 2.5 seconds is 3,110,400 ledgers, not 1,555,200.
    assert!(ttl >= 3_110_400, "ttl was {ttl}");
}

#[test]
fn tick_publishes_what_it_measured() {
    let (env, clock) = setup(HOUR, 8);
    run(&env, 1_440, 2_500);
    clock.tick();
    assert_eq!(env.events().all().events().len(), 1);
}

#[test]
#[should_panic]
fn rejects_a_window_that_is_too_small() {
    setup(1, 1);
}
