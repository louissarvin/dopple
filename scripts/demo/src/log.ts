/** One JSON line per event on stdout. Never pass secrets. */
export function log(event: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ t: new Date().toISOString(), event, ...fields }, (_, v) =>
    typeof v === 'bigint' ? v.toString() : v,
  );
  process.stdout.write(`${line}\n`);
}

export function fail(event: string, err: unknown): never {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`${JSON.stringify({ t: new Date().toISOString(), event, error: message })}\n`);
  process.exit(1);
}
