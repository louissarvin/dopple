export const LEDGER_SECONDS = 5

export interface LedgerClock {
  ledger: number
  /** Unix seconds when `ledger` closed. */
  closeTime: number
}

/** Approximate wall time of a ledger. Ledgers close about every 5 seconds, so this is an estimate. */
export function ledgerToDate(ledger: number, clock: LedgerClock): Date {
  return new Date(
    (clock.closeTime + (ledger - clock.ledger) * LEDGER_SECONDS) * 1000,
  )
}
