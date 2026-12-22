import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../prisma/generated/client.ts';
import { DATABASE_URL } from '../config/main-config.ts';

// One pooled client per process; pg's pool caps connections.
const adapter = new PrismaPg({ connectionString: DATABASE_URL, max: 10 });

export const prismaQuery = new PrismaClient({ adapter });
export { Prisma } from '../../prisma/generated/client.ts';
