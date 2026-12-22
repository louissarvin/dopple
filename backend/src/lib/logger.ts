import pino from 'pino';
import { LOG_LEVEL } from '../config/main-config.ts';

/** Structured JSON logs. Secrets are redacted at the serializer, so a careless field can't leak them. */
export const logger = pino({
  level: LOG_LEVEL,
  base: { service: 'doppel-backend' },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-api-key"]',
      'res.headers["set-cookie"]',
      '*.password',
      '*.secret',
      '*.token',
      '*.apiKey',
      '*.databaseUrl',
      '*.DATABASE_URL',
      '*.connectionString',
      '*.authorization',
      '*.headers.authorization',
      '*.ATTESTOR_SECRET',
      '*.CHANNELS_API_KEY',
      '*.ADMIN_SECRET',
    ],
    censor: '[redacted]',
  },
});

export type Logger = typeof logger;

/** Strip credentials and paths from a provider URL before it reaches a log line. */
export function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'invalid-url';
  }
}
