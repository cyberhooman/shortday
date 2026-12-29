# Shortday

**Finds the time rules in a Stellar contract that get shorter when ledgers get faster, and shows the fix.**

[Open the page](https://cyberhooman.github.io/shortday/). No wallet, no install.

![Blend's lending pool on mainnet. Each rule is a measuring tape. The tape says 40 minutes, but at 2.5 seconds per ledger it only reaches 20 on the scale of real time.](docs/top.png)

Each rule is a measuring tape. The numbers on the tape are what the contract counts. The scale below is real time. You can pull the tapes to any ledger speed.

Many Stellar contracts count time in ledgers. The usual line is `const DAY: u32 = 17280`, because a ledger is supposed to take 5 seconds. If ledgers get faster, every rule built on that number gets shorter. Nobody changes the code and nobody gets an error.

In September 2026 this really happened. Protocol 28 took ledgers from 5.6 seconds to 5.0. I measured the million ledgers before and after it. A rule of 518,400 ledgers, which people write when they mean 30 days, went from 33.8 days to 30.0. Of the 161 mainnet programs I looked at, the code of at least 55 was already on mainnet before that day.

That time the rules landed on the number most authors had in mind, so nothing is broken today. The next step goes past it. Validators can already vote for 4 seconds, and Stellar's 2025 roadmap names 2.5. Then a 30 day lock opens on day 15.

![The same 518,400 ledgers: 33.8 days until 16 September, 30 today, 24 at 4 seconds, 15 at 2.5.](docs/days.png)

## How to run

You need Node 22.18 or newer.

```bash
npm install
npm start
```

Open http://localhost:4173, paste a contract ID and press Scan. In a terminal it works on a live contract or on a file you just built:

```bash
npm run scan -- CCM5AWFXC3CBQQHLMVHSBSJRWIWSOZ5XZE2CTHFQGUKLCGQ3VLOUUTEC
npm run scan -- wasm/example_locks.wasm
```

## Who it is for

A team with a contract already live on Stellar, and the person who audits it. They have one question: what in our contract changes if ledgers get faster? Today they read all the source again and look for numbers. If the contract came from another team, they may not even have the source. Shortday needs only the contract ID.

## What I found on mainnet

I took a sample of seven days of mainnet events on 25 December 2026. That gave 455 contracts running 161 different programs.

| | Programs |
| --- | --- |
| Count time in ledgers with the length in the code, for upgrade delays, subscriptions and auctions | 9 |
| Keep storage alive for a fixed number of ledgers | at least 133 |
| Of those, temporary storage, which is deleted for good when it ends | 19 |

![A subscription contract on mainnet. At 2.5 seconds per ledger the longest rule goes from 7 days to 3.5, and the wait before an upgrade from 3 days to 36 hours.](docs/subscriptions.png)

![Contracts on mainnet that count time in ledgers, before 16 September, now and at 2.5 seconds.](docs/table.png)

Two examples you can open: [Blend's lending pool](https://cyberhooman.github.io/shortday/?id=CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD) and [a subscription contract](https://cyberhooman.github.io/shortday/?id=CCM5AWFXC3CBQQHLMVHSBSJRWIWSOZ5XZE2CTHFQGUKLCGQ3VLOUUTEC).

The full list is in [data/census.json](data/census.json). Two programs are counted there without a name. I wrote to the teams I think they belong to on 25 December and want to give them time first. The public node cuts long answers short, so the sample covers 3,285 of the 120,759 ledgers in that week. It is not all of Stellar.

## How well it works

I gave the scanner an exam. For 15 contracts an AI agent wrote down the answers from the public source first, before the scanner had seen them. One contract does not count, because its answers were read too early. The other 14 have 59 rules:

| | Result |
| --- | --- |
| Rules with the number in the code | 29 of 29 found |
| Rules with the number somewhere else, for example in storage | 24 of 30 functions named |
| Clock rules reported that are not in the source | 2, both in one contract, fixed after the exam |

Run it with `npm run exam`. One of these contracts was upgraded on mainnet after the exam. The command skips it now, so today it prints 22 of 22. The link to every line of source is in [data/exam.json](data/exam.json).

Then a second agent checked 19 more live contracts against their public source. Of 61 rules with the number in the code, the scanner found 55, hinted at 3 and missed 3. It invented none. The three were limits on a setting, and it now hints at one of them. The list, with links to the three, is in [data/second-check.json](data/second-check.json).

## The fix

![The old way and the new way side by side.](docs/fix.png)

Locks, limits and votes should not count ledgers at all. Store a time and compare it with the ledger's clock. `Deadline` in the small Rust crate [ledger-time](contracts/ledger-time/src/lib.rs) does this:

```rust
use ledger_time::{Deadline, DAY}; // DAY is 86,400 seconds

let end = Deadline::after(&env, 30 * DAY);
if end.has_passed(&env) { /* open */ }
```

Storage is different. The network only takes a number of ledgers there. `Pace` in the same crate measures how fast ledgers really close, from two moments your contract has seen itself. `storage_life` turns days into ledgers with it, and never asks for more than the network allows.

If you do not want to store those moments, ask [ledger-clock](contracts/ledger-clock/src/lib.rs), a shared contract that anyone can tick once a day. It has no owner. The ledger number and the time both come from the network, so the person who ticks it cannot lie about them.

## Use it in your own project

Check a contract from any folder:

```bash
npx github:cyberhooman/shortday scan my_contract.wasm --fail-on clock
```

`--fail-on clock` exits with 1 when a clock rule is found. `temporary` and `storage` are stricter. `--json` prints the report for other programs. In GitHub Actions:

```yaml
- uses: cyberhooman/shortday@main
  with:
    wasm: target/wasm32v1-none/release/my_contract.wasm
```

The Rust crate:

```toml
[dependencies]
ledger-time = { git = "https://github.com/cyberhooman/shortday" }
```

The crate works with soroban-sdk 22 to 30. Cargo may add a second, newer SDK for it. If the build complains about that, point it at the version you use:

```bash
cargo update -p soroban-sdk@30.1.0 --precise 22.0.11
```

## On testnet

| What | Where |
| --- | --- |
| ledger-clock | [CAHRCAXK...X35M7](https://stellar.expert/explorer/testnet/contract/CAHRCAXKLDRUOZMZPMQPVGKZPWVTEP5TXLW4PA6PSJPSTEPJ4MGX35M7) |
| example-locks, one lock that counts ledgers and one that uses real time | [CAY55S3T...72E2P](https://stellar.expert/explorer/testnet/contract/CAY55S3TI3RUYY6FUBL53PLP5U3WUFFI4DXM56M246I6CU3GN7T72E2P) |
| Clock deployed | [tx 95042c20](https://stellar.expert/explorer/testnet/tx/95042c203ab01fe7cc607a06a819d4fbdee8892b477fee04fbaf8d804144208b) |
| Both locks started | [tx 74bd5d71](https://stellar.expert/explorer/testnet/tx/74bd5d719c0a7eb5c2430a344775f463f25518bc48be06fe540b963d86f03e89) |

In my tests the ledger lock opens on day 24 at 4 seconds and on day 15 at 2.5. The other one stays at day 30. `npm run testnet` does all of it again with a new throwaway account. The key stays in `.keys/`, which git ignores.

## How it works

![The scanner starts at the ledger number and follows it to a deadline, a waiting time, a period or a number from storage.](docs/how.png)

A Stellar contract is a WebAssembly file, and it gets the ledger number by calling a host function. So I start there and follow the number through the code. If a fixed number is added to it and the result is stored or compared, that is a deadline. If two ledger numbers are subtracted and the result is compared with a fixed number, that is a waiting time. If a fixed number goes into a call that extends storage, that is storage life.

A function that can reach the ledger number shows up in the report, even when the scanner could not see what it is used for. One exception: `approve`, `allowance`, `transfer_from` and `burn_from` are left out when the length is not in the code, because every token has them.

Tests: `npm run check` runs types and 60 tests in a few seconds. `cargo test --workspace` in `contracts/` runs 19 more. The contracts are built with Rust 1.101.0, stellar-cli 30.1.0 and soroban-sdk 30.1.0.

## What it cannot do

- It can miss rules, so an empty result is not a proof. Limits on a setting and lengths in a list get a hint at best. In 20 of the 161 programs there was a part it could not follow to the end, and the report says so.
- It cannot see numbers that live in storage. If an admin saved 518,400 as a setting last year, it only names the function.
- It does not know what the author meant. A ledger count can be on purpose.
- Big programs can take half a minute.
- `ledger-time` and `ledger-clock` have not been audited, and the clock is only on testnet. After a change of speed the clock needs about 8 days of ticks to follow it completely.
- I wrote to two teams on 25 December. I have not talked to the teams behind the other contracts yet.

## Sources

- [CAP-70](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0070.md) made the close time a setting that validators vote on. It warns that "downstream systems may assume a consistent 5 second block time".
- [NetworkConfig.h](https://github.com/stellar/stellar-core/blob/master/src/ledger/NetworkConfig.h) in stellar-core allows 4,000 to 5,000 milliseconds today.
- [Protocol upgrades](https://stellar.org/protocol-upgrades) describes the change in September. `npm run history` measures it.
- The [2025 roadmap](https://stellar.org/foundation/roadmap) says "We're aiming for Stellar-core to support ledger close times of 2.5 seconds (down from 5)". It is not done yet, and I found no new date.

Other tools I found on 25 December 2026: [persist-core](https://github.com/Persist-ttl/persist-core), [sorark](https://github.com/sorark-labs/sorark) and [soroban-lint](https://github.com/Mossad-esc/soroban-lint) look for storage mistakes, mostly in the source. [TTLGuard](https://github.com/Ritesh-Gupta-op/ttl_gaurd) tests your own contract while ledgers pass and checks the storage life of live ones. [stellar-upgrade-radar](https://github.com/UprarLabs/stellar-upgrade-radar) checks if an app is ready for Protocol 30. I found none that shows how a contract's rules change with ledger speed.

I built this from 24 December 2026 on. The repo starts with one commit because the first version held contract programs without a licence.

MIT licence. The two Blend programs in `test/mainnet` and the one in `data/samples` are Blend's, also MIT, see [LICENSE-blend.txt](test/mainnet/LICENSE-blend.txt). The fonts Anybody, Hanken Grotesk and Geist Mono are under the Open Font License, see [web/fonts/licences](web/fonts/licences).
