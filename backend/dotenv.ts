import { config } from 'dotenv';
import { fileURLToPath } from 'node:url';

// backend/.env first, then the repo-root .env (where ATTESTOR_SECRET lives). Real env vars win over both.
config({ path: [fileURLToPath(new URL('./.env', import.meta.url)), fileURLToPath(new URL('../.env', import.meta.url))], quiet: true });
