import { expect, it } from 'vitest';
import { parseProjectionScopes } from './projection-preparation.js';
const actorId = '10000000-0000-4000-8000-000000000001';
const financialSpaceId = '20000000-0000-4000-8000-000000000002';
it('accepts only an explicit bounded list of unique owner and space pairs', () => {
  expect(parseProjectionScopes([{ actorId, financialSpaceId }])).toEqual([
    { actorId, financialSpaceId },
  ]);
  for (const value of [
    [],
    {},
    [{ actorId }],
    [{ actorId, financialSpaceId, all: true }],
    [{ actorId: 'secret-marker', financialSpaceId }],
    Array.from({ length: 1001 }, () => ({ actorId, financialSpaceId })),
    [
      { actorId, financialSpaceId },
      { actorId, financialSpaceId },
    ],
  ]) {
    expect(() => parseProjectionScopes(value)).toThrow('invalid_ledger_projection_scopes');
  }
});
