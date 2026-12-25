# Security policy

Doppel is hackathon software running on Stellar testnet. It has had AI-driven reviews only, no professional audit, and it is not production-ready. Do not protect real funds with it.

## Reporting a vulnerability

Report privately through GitHub's private vulnerability reporting: open this repository's **Security** tab and choose **Report a vulnerability**. Please do not open a public issue for a security problem.

Include what you found, how to reproduce it (a failing test or a testnet transaction is ideal), and the impact you expect.

## What to expect

- An acknowledgment within 3 days.
- A first assessment within 7 days, with a plan and a timeline if the report is valid.
- Credit in the fix's notes unless you ask to stay anonymous.
- No action against good-faith research that stays within scope and avoids harm to others.

## Scope

In scope:

- `contracts/` (`doppel-policy`, `doppel-registry`, `doppel-allowlist`, `doppel-match`) and the deployed testnet ids in [`deployments/testnet.json`](deployments/testnet.json).
- `backend/` (API, indexer, attestor, wallet relay) and `web/`.
- `packages/` (`check`, `swk`, `agent`, `cli`).

Out of scope:

- OpenZeppelin stellar-accounts, Smart Account Kit, Stellar Wallets Kit and other upstream code. Report those to their maintainers.
- Denial of service against public RPC or Horizon providers, spam, and social engineering.
- Anything that touches mainnet funds or accounts you do not own.

## Privileged roles

Every privileged role, what it can do and its limits are listed in the README under [Security](README.md#security) and in [contracts/README.md](contracts/README.md). In short: one admin key for the registry and policy, held off server; one attestor key that can only report and extend listings; policy upgrades wait 17,280 ledgers and are evented; the registry and the allowlist cannot be upgraded.
