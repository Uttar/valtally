import { expect, it } from 'vitest';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { describeMcpContract } from './contract.js';

it('fingerprints the catalog independently of object/tool ordering and detects semantic drift', () => {
  const tools: Tool[] = [
    {
      name: 'one',
      inputSchema: { type: 'object', properties: { body: { type: 'string' } } },
      description: 'today rates',
    },
    { name: 'two', inputSchema: { type: 'object' } },
  ];
  const original = describeMcpContract('https://synthetic.invalid/mcp', tools);
  expect(describeMcpContract('https://synthetic.invalid/mcp', [...tools].reverse())).toEqual(
    original,
  );
  expect(
    describeMcpContract('https://synthetic.invalid/mcp', [
      { ...tools[0]!, description: 'historical rates' },
      tools[1]!,
    ]).tools_sha256,
  ).not.toBe(original.tools_sha256);
  expect(original).toMatchObject({
    instance_origin: 'https://synthetic.invalid',
    tool_count: 2,
    fingerprint_version: 1,
  });
});
