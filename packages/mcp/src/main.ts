#!/usr/bin/env bun
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { VERSION, createDoppelServer } from './server.ts';

// stdout is the JSON-RPC channel; anything for humans goes to stderr.
serveStdio(() => createDoppelServer());
process.stderr.write(`doppel-mcp ${VERSION} on stdio (read-only; Doppel API: ${process.env.DOPPEL_API_URL || process.env.DOPPEL_API || 'none, using Horizon history'})\n`);
