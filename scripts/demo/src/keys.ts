import { Keypair } from '@stellar/stellar-sdk';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PATHS } from './config.ts';

export type Role = 'payer' | 'admin' | 'attestor' | 'signerA' | 'signerB' | 'signerC' | 'signerD' | 'signerEA' | 'signerEB' | 'signerFA' | 'signerFB' | 'agent' | 'real' | 'owner' | 'merchant' | 'stranger' | 'newcomer';

/** Fresh demo keys for one run, stored 0600 under proofs/.keys/<run>/ (gitignored). */
export class RunKeys {
  readonly dir: string;
  private readonly keys = new Map<Role, Keypair>();

  constructor(readonly runId: string) {
    mkdirSync(dirname(PATHS.keys), { recursive: true });
    mkdirSync(PATHS.keys, { recursive: true, mode: 0o700 });
    const ignore = join(PATHS.keys, '.gitignore');
    if (!existsSync(ignore)) writeFileSync(ignore, '*\n');
    this.dir = join(PATHS.keys, runId);
    mkdirSync(this.dir, { mode: 0o700 });
  }

  create(roles: readonly Role[]): void {
    for (const r of roles) this.keys.set(r, Keypair.random());
    const file = join(this.dir, 'keys.json');
    const body = Object.fromEntries([...this.keys].map(([r, k]) => [r, { public: k.publicKey(), secret: k.secret() }]));
    writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
  }

  get(role: Role): Keypair {
    const k = this.keys.get(role);
    if (!k) throw new Error(`no key for ${role}`);
    return k;
  }

  publics(): Record<string, string> {
    return Object.fromEntries([...this.keys].map(([r, k]) => [r, k.publicKey()]));
  }
}
