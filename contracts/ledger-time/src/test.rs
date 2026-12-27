extern crate std;

use super::*;
use soroban_sdk::{contract, contractimpl, symbol_short, testutils::Ledger};

fn point(ledger: u32, time: u64) -> Checkpoint {
    Checkpoint { ledger, time }
}

#[test]
fn a_day_is_17280_ledgers_only_at_five_seconds() {
    assert_eq!(DEFAULT_PACE.ledgers_for(DAY), 17_280);
    let fast = Pace::between(&point(0, 0), &point(34_560, DAY)).unwrap();
    assert_eq!(fast.ledgers_for(DAY), 34_560);
    assert_eq!(fast.millis_per_ledger(), 2_500);
    assert_eq!(fast.seconds_for(17_280), DAY / 2);
}

#[test]
fn rounds_storage_life_up() {
    let pace = Pace {
        ledgers: 1,
        seconds: 5,
    };
    assert_eq!(pace.ledgers_for(0), 0);
    assert_eq!(pace.ledgers_for(1), 1);
    assert_eq!(pace.ledgers_for(5), 1);
    assert_eq!(pace.ledgers_for(6), 2);
}

#[test]
fn says_nothing_when_it_cannot_measure() {
    // Same second, which Protocol 30 allows for two ledgers in a row.
    assert_eq!(Pace::between(&point(10, 100), &point(11, 100)), None);
    // Same ledger.
    assert_eq!(Pace::between(&point(10, 100), &point(10, 100)), None);
    // Backwards.
    assert_eq!(Pace::between(&point(11, 105), &point(10, 100)), None);
}

#[test]
fn never_overflows() {
    let pace = Pace {
        ledgers: u32::MAX,
        seconds: 1,
    };
    assert_eq!(pace.ledgers_for(u64::MAX), u32::MAX);
    let slow = Pace {
        ledgers: 1,
        seconds: u64::MAX,
    };
    assert_eq!(slow.seconds_for(u32::MAX), u64::MAX);
}

/// For any speed from 0.5 to 20 seconds, the storage life we ask for must cover
/// the real time wanted, and must not overshoot by more than one ledger.
#[test]
fn covers_the_time_wanted_at_any_speed() {
    let mut seed: u64 = 42;
    let mut next = |max: u64| {
        // xorshift, so the test needs no extra crate and always runs the same
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed % max
    };
    for _ in 0..20_000 {
        let ms_per_ledger = 500 + next(19_500);
        let ledgers = 1_000 + next(1_000_000);
        let seconds = ledgers * ms_per_ledger / 1000;
        let pace = Pace::between(&point(7, 7), &point(7 + ledgers as u32, 7 + seconds)).unwrap();
        let wanted = 1 + next(365 * DAY);
        let got = pace.ledgers_for(wanted) as u128;
        assert!(got * seconds as u128 >= wanted as u128 * ledgers as u128);
        assert!((got - 1) * (seconds as u128) < wanted as u128 * ledgers as u128);
    }
}

#[test]
fn deadline_follows_the_clock_on_the_wall() {
    let env = Env::default();
    env.ledger().set_timestamp(1_000);
    env.ledger().set_sequence_number(50);
    let d = Deadline::after(&env, DAY);
    // A million ledgers later but only one second: still locked.
    env.ledger().set_sequence_number(1_000_050);
    env.ledger().set_timestamp(1_001);
    assert!(!d.has_passed(&env));
    assert_eq!(d.seconds_left(&env), DAY - 1);
    env.ledger().set_timestamp(1_000 + DAY);
    assert!(d.has_passed(&env));
    assert_eq!(d.seconds_left(&env), 0);
}

#[contract]
struct Keeper;

#[contractimpl]
impl Keeper {
    pub fn keep(env: Env, ledgers: u32) {
        let key = symbol_short!("k");
        env.storage().temporary().set(&key, &1u32);
        env.storage().temporary().extend_ttl(&key, ledgers, ledgers);
    }
}

/// 120 days at 2.5 seconds is more than the 3,110,400 ledgers mainnet allows.
#[test]
fn storage_life_stays_below_the_network_maximum() {
    let env = Env::default();
    env.ledger().set_max_entry_ttl(3_110_400);
    let keeper = KeeperClient::new(&env, &env.register(Keeper, ()));
    let fast = Pace {
        ledgers: 2,
        seconds: 5,
    };
    assert_eq!(fast.ledgers_for(120 * DAY), 4_147_200);
    assert!(keeper.try_keep(&fast.ledgers_for(120 * DAY)).is_err());

    let life = env.as_contract(&keeper.address, || fast.storage_life(&env, 120 * DAY));
    assert!(life <= 3_110_400);
    keeper.keep(&life);
    // Short enough, so nothing is cut off.
    let month = env.as_contract(&keeper.address, || fast.storage_life(&env, 30 * DAY));
    assert_eq!(month, 1_036_800);
}

/// Why the checkpoint has to be a recent one.
#[test]
fn an_old_checkpoint_hides_a_new_speed() {
    let speed_up = 180 * DAY / 5;
    let now = point((speed_up + 7 * DAY * 2 / 5) as u32, 187 * DAY);
    let since_deploy = Pace::between(&point(0, 0), &now).unwrap();
    let last_week = Pace::between(&point(speed_up as u32, 180 * DAY), &now).unwrap();
    // At 2.5 seconds each, how long do these "30 days" really last?
    assert_eq!(since_deploy.ledgers_for(30 * DAY) as u64 * 5 / 2 / DAY, 15);
    assert_eq!(last_week.ledgers_for(30 * DAY) as u64 * 5 / 2 / DAY, 30);
}
