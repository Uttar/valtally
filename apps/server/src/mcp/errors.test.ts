import { describe, expect, it } from 'vitest';
import { mcpError, safeDiagnostics } from './errors.js';

describe('MCP safe error details', () => {
  it('keeps declared field locations but drops values, prose and unknown property names', () => {
    const correlation = '11111111-1111-4111-8111-111111111111';
    expect(
      safeDiagnostics(
        {
          correlation_id: correlation,
          detail: 'synthetic private document',
          errors: [
            { pointer: '/body/items/0/quantity', code: 'invalid', value: 'secret' },
            { pointer: '/body/synthetic_private_key', code: 'unexpected' },
            { pointer: '/body/quantity', code: 'synthetic_private_value' },
          ],
        },
        {
          properties: {
            body: { properties: { items: { items: { properties: { quantity: {} } } } } },
          },
        },
      ),
    ).toEqual({
      correlation_id: correlation,
      errors: [{ pointer: '/body/items/0/quantity', code: 'invalid' }],
    });
    expect(safeDiagnostics({ correlation_id: 'synthetic private value' }, {})).toEqual({});
  });

  it('distinguishes stale reads and uncertain writes without recommending a fresh write', () => {
    const uncertain = mcpError('operation_failed', { status: 500 });
    expect(uncertain.isError).toBe(true);
    expect(JSON.stringify(uncertain)).toContain('check_result_or_retry_same_request');
    expect(JSON.stringify(mcpError('precondition_failed'))).toContain('reread_and_reconcile');
    expect(JSON.stringify(mcpError('insufficient_scope'))).toContain('reauthorize');
  });
});
