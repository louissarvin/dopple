/** Judge-facing claim per proof. Each names the matching tier and the expected code. */
export interface ClaimInput {
  real: string;
  p: string;
  censusDate: string;
  x402Verdict: string;
  liveUntil: number;
  expires: number;
  upgradeDelay: number;
  canonicalDelay: number;
  proposedAt: number;
  eta: number;
  n1Code: number;
  n1Name: string;
}

const fp = (a: string) => `${a.slice(0, 4)}${a.slice(-4)}`;

export const CLAIMS: Record<number, (i: ClaimInput) => string> = {
  1: (i) =>
    `No tier, no error code (SUCCESS): wallet A, with no history, pays REAL 0.1 XLM through the Doppel policy (only SAC transfers of at least 0.1 XLM teach history), which stores Fp(A, "${fp(i.real)}") -> REAL. Later STRONG and SUFFIX checks compare against this fingerprint.`,
  2: () =>
    'SUFFIX tier, #3907 SuffixLookalike (FAILED): A pays FAKE, a ground suffix-only lookalike of REAL (last 4 chars equal, first 4 differ), the family behind most measured losses. The tx lands FAILED and its diagnostic events carry Error(Contract, #3907) from the policy.',
  3: (i) =>
    `Registry listing, no lookalike tier, #3903 KnownPoisoner (FAILED): replay of census case 6 (${i.censusDate}, PROBABLE), where a sender with no history of the twin paid the lookalike ${i.p}. The attestor lists that address in the demo registry; wallet B, with no history, pays it and the tx lands FAILED with #3903.`,
  4: (i) =>
    `STRONG tier (first 4 + last 4), #3902 Lookalike (FAILED): an x402 paywall with payTo swapped to STRONG_FAKE is refused off chain by the agent client's onBeforePaymentCreation hook (doppelX402 from @doppel/agent: STRONG LOOKALIKE, verdict ${i.x402Verdict}) before any signing, with no tx. The agent key then transfers from A to STRONG_FAKE on its CallContract(XLM SAC) rule; the tx lands FAILED with #3902.`,
  5: (i) =>
    `Muxed STRONG tier on the full M strkey with a different base, #3904 MuxedLookalike (FAILED after the timelocked upgrade): policy v1 ships without the muxed rule (labeled) and a demo-only upgrade_delay of ${i.upgradeDelay} ledgers (the canonical deployment uses ${i.canonicalDelay}, about 1 day). A, B and C each pay M_REAL, then the M lookalike M_FAKE, with SUCCESS. At ledger ${i.proposedAt} the admin calls propose_upgrade(v2), which publishes upgrade_proposed with eta ${i.eta}; execute_upgrade before eta is refused with #3912 Timelocked (simulation). Once the delay passes, execute_upgrade lands, and the same M_FAKE payment then lands FAILED with #3904 on all three wallets while M_REAL still passes.`,
  6: (i) =>
    `No tier, no error code (registry TTL): getLedgerEntries on the registry's temporary Threat(P) entry returns liveUntilLedgerSeq ${i.liveUntil}; the listing carries expires ${i.expires}, so it lapses on its own and can never be auto-restored.`,
  7: () =>
    'Owner exit: SUFFIX tier, #3907 SuffixLookalike before the exit, then no error code (SUCCESS). Wallet C pays FAKE and the tx lands FAILED with #3907. The owner calls remove_policy for Doppel on rule 0, authorized by the rule signer alone, and it lands SUCCESS without any destination check. The same payment to FAKE then lands SUCCESS under the threshold policy alone: Doppel can only block, never trap.',
  8: () =>
    'Strict mode, no lookalike tier, #3913 UnknownCall (FAILED): wallet D, installed with strict = true, calls execute(registry, "extend", []), a function with no built-in recipient rule and no decoder entry. The tx lands FAILED with #3913. The same call from non-strict wallet A lands SUCCESS.',
  9: (i) =>
    `Signer-policy guard (N1 fix), no lookalike tier, #${i.n1Code} ${i.n1Name} (FAILED): the owner tries to remove the OZ threshold policy from a rule that carries Doppel, once on the same rule (wallet B, rule 0) and once across rules (wallet A, rule 0 authorizing removal from agent rule 1). Both txs land FAILED with #${i.n1Code}, and both rules keep [threshold(1), Doppel], so Doppel is never left as a rule's only gate.`,
  10: () =>
    'Key loss recovery (N7 fix), no lookalike tier, no error code (SUCCESS): wallet E has two Ed25519 signers on a 1-of-2 rule with [threshold(1), Doppel] and the default require_all_signers = false. Key A is treated as lost. Key B alone signs remove_signer for A, which lands SUCCESS, then pays REAL 0.1 XLM, which lands SUCCESS. 10b, the opt-in require_all_signers = true on wallet F: key B alone tries to pay REAL and the tx lands FAILED with #3901 NoSigner, yet B alone can still remove lost key A (SUCCESS) and then pays REAL (SUCCESS). Losing one key never freezes the wallet.',
};

export const claim = (id: number, i: ClaimInput): string => {
  const f = CLAIMS[id];
  if (!f) throw new Error(`no claim for proof ${id}`);
  return f(i);
};
