import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: './schema.prisma',
  migrations: { path: './migrations' },
  // Read directly (not env()) so `prisma generate` works without a database, e.g. in the Docker build.
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
