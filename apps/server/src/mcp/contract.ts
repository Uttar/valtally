import { createHash } from 'node:crypto';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { McpIdentityProvider } from '../../identity-provider.js';
import { mcpSkill } from './skill.js';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, child]) => [key, canonical(child)]),
    );
  return value;
}

/** Public diagnostics, independent of runtime credentials or deployment files. */
export function describeMcpContract(
  resource: string,
  tools: readonly Tool[],
  local = false,
  setup?: Pick<McpIdentityProvider, 'clients' | 'callbackPort' | 'toolProfile'>,
) {
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  return {
    instance_origin: new URL(resource).origin,
    resource,
    fingerprint_version: 1,
    tool_count: tools.length,
    tools_sha256: digest(
      JSON.stringify(
        canonical([...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))),
      ),
    ),
    hosted_skill_sha256: digest(mcpSkill(resource, local, setup)),
  };
}
