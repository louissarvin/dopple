import { logger } from './logger.ts';

const TICK_MS = 100;
const WARN_MS = 1000;

let maxSinceRead = 0;
let timer: ReturnType<typeof setInterval> | null = null;

/** Measure event loop stalls by timer drift; workers share this loop with HTTP, so a stall delays every request. */
export function startLoopLagMonitor(): void {
  if (timer) return;
  let last = performance.now();
  timer = setInterval(() => {
    const now = performance.now();
    const stall = now - last - TICK_MS;
    last = now;
    if (stall > maxSinceRead) maxSinceRead = stall;
    if (stall > WARN_MS) logger.warn({ stallMs: Math.round(stall) }, 'event loop stalled');
  }, TICK_MS);
  timer.unref();
}

/** Longest stall since the previous call, in ms. */
export function readMaxLoopStall(): number {
  const m = Math.max(0, Math.round(maxSinceRead));
  maxSinceRead = 0;
  return m;
}
