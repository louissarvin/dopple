import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { toStroops } from '../src/x402-paid/horizon.ts';
import { X402_PAID_PROOFS_PATH, X402PaidFile } from '../src/x402-paid/schema.ts';

describe('x402 paid-check proof', () => {
  test('the recorded run parses and is self-consistent', () => {
    const f = X402PaidFile.parse(JSON.parse(readFileSync(X402_PAID_PROOFS_PATH, 'utf8')));
    expect(f.hook.payTo).toBe(f.requirement.payTo);
    expect(f.settlement.amount).toBe(f.requirement.amount);
    expect(f.settlement.feeSource).not.toBe(f.payer);
  });

  test('a malformed record is rejected', () => {
    const f = JSON.parse(readFileSync(X402_PAID_PROOFS_PATH, 'utf8'));
    expect(() => X402PaidFile.parse({ ...f, settlement: { ...f.settlement, hash: 'nothex' } })).toThrow();
    expect(() => X402PaidFile.parse({ ...f, requirement: { ...f.requirement, scheme: 'upto' } })).toThrow();
  });

  test.each([
    ['0.0100000', '100000'],
    ['1', '10000000'],
    ['12.5', '125000000'],
    ['0.0000001', '1'],
  ])('toStroops(%s) = %s', (a, s) => {
    expect(toStroops(a)).toBe(s);
  });
});
