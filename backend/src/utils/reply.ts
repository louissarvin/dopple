import type { FastifyReply } from 'fastify';

export const ok = <T>(reply: FastifyReply, data: T, code = 200): FastifyReply =>
  reply.code(code).send({ success: true, error: null, data });

export const explorerTx = (hash: string): string => `https://stellar.expert/explorer/public/tx/${hash}`;
export const explorerAccount = (address: string): string => `https://stellar.expert/explorer/public/account/${address}`;
