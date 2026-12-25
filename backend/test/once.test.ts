import './helpers.ts';
import { describe, expect, test } from 'bun:test';
import type { TailResult } from '../src/workers/indexer.ts';
import { runWorkerOnce, type OnceSteps } from '../src/workers/once.ts';

const pass = (r: Partial<TailResult>): TailResult => ({ pages: 1, events: 10, ledger: null, latest: null, caughtUp: false, failed: false, ...r });

function steps(tails: TailResult[], over: Partial<OnceSteps> = {}): OnceSteps & { calls: string[] } {
  const calls: string[] = [];
  let i = 0;
  return {
    calls,
    tail: async () => {
      calls.push('tail');
      return tails[Math.min(i++, tails.length - 1)]!;
    },
    enrich: async () => (calls.push('enrich'), true),
    registry: async () => calls.push('registry'),
    cleanup: async () => (calls.push('cleanup'), true),
    errorLogs: async () => void calls.push('errorLogs'),
    ...over,
  };
}

describe('runWorkerOnce (batch worker for a scheduled job)', () => {
  test('tails until caught up, then enriches, replays the registry and prunes, in that order', async () => {
    const s = steps([pass({ ledger: 100, latest: 300 }), pass({ ledger: 200, latest: 300 }), pass({ ledger: 300, latest: 300, caughtUp: true })]);
    const r = await runWorkerOnce(60_000, s);
    expect(r).toMatchObject({ ok: true, passes: 3, ledger: 300, latest: 300, caughtUp: true, failed: [] });
    expect(s.calls).toEqual(['tail', 'tail', 'tail', 'enrich', 'registry', 'cleanup', 'errorLogs']);
  });

  test('stops at the deadline without catching up; the saved cursor carries the rest to the next run', async () => {
    let t = 0;
    const now = () => t;
    let ledger = 0;
    const s = steps([], {
      tail: async () => {
        t += 40_000; // each pass takes 40 s of a 100 s budget
        ledger += 100;
        return pass({ ledger, latest: 10_000 });
      },
    });
    const r = await runWorkerOnce(100_000, s, now);
    expect(r).toMatchObject({ ok: true, passes: 3, ledger: 300, caughtUp: false });
  });

  test('stops when a pass makes no progress (provider behind the cursor) instead of spinning', async () => {
    const s = steps([pass({ ledger: 500, latest: 400 }), pass({ ledger: 500, latest: 400 })]);
    const r = await runWorkerOnce(60_000, s);
    expect(r.passes).toBe(2);
    expect(r.ok).toBe(true);
  });

  test('a failed tail or prune fails the run; a failed testnet registry refresh does not', async () => {
    const tailFail = await runWorkerOnce(60_000, steps([pass({ failed: true })]));
    expect(tailFail).toMatchObject({ ok: false, failed: ['tail'] });

    const pruneFail = await runWorkerOnce(60_000, steps([pass({ caughtUp: true })], { cleanup: async () => false }));
    expect(pruneFail).toMatchObject({ ok: false, failed: ['cleanup'] });

    const registryFail = await runWorkerOnce(
      60_000,
      steps([pass({ caughtUp: true })], {
        registry: async () => {
          throw new Error('testnet down');
        },
      })
    );
    expect(registryFail).toMatchObject({ ok: true, failed: ['registry'] });
  });
});
