// One bounded worker batch for a scheduled job, then exit: 0 on success, 1 on failure.
import './dotenv.ts';

import { logger } from './src/lib/logger.ts';
import { prismaQuery } from './src/lib/prisma.ts';
import { runWorkerOnce } from './src/workers/once.ts';

const budgetSec = Number(process.env.ONCE_BUDGET_SEC || 480);
if (!Number.isFinite(budgetSec) || budgetSec < 30 || budgetSec > 3600) {
  process.stderr.write('FATAL: ONCE_BUDGET_SEC must be a number in [30, 3600]\n');
  process.exit(1);
}

let code = 1;
try {
  const report = await runWorkerOnce(budgetSec * 1000);
  code = report.ok ? 0 : 1;
} catch (err) {
  logger.error({ err }, 'batch run crashed');
} finally {
  await prismaQuery.$disconnect().catch(() => undefined);
}
process.exit(code);
