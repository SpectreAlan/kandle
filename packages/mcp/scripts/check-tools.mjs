#!/usr/bin/env node
// Starts an MCP server over stdio and checks that it lists the Kandle tools.
//
//   node packages/mcp/scripts/check-tools.mjs <command> [args...]
//   node packages/mcp/scripts/check-tools.mjs docker run -i --rm kandle-mcp
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error('Usage: check-tools.mjs <command> [args...]');
  process.exit(2);
}

const client = new Client({ name: 'kandle-check', version: '0.0.0' });
const timer = setTimeout(() => {
  console.error('Timed out waiting for the MCP server');
  process.exit(1);
}, 60_000);

try {
  await client.connect(new StdioClientTransport({ command, args, stderr: 'inherit' }));
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  console.log(`${names.length} tools: ${names.join(', ')}`);
  if (!names.includes('get_bridge_status')) throw new Error('get_bridge_status is missing');
  await client.close();
  clearTimeout(timer);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
