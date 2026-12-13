import { describe, expect, it } from 'vitest';

import { PROBLEM_CODES } from '../../../server/src/http/problem.js';
import { problemMessage } from './problems.js';

describe('Problem localization contract', () => {
  it('maps every top-level code the server currently emits', () => {
    const unknown = problemMessage('synthetic_unknown_wire_code');
    const unmapped = PROBLEM_CODES.filter((code) => problemMessage(code) === unknown);

    expect(unmapped).toEqual([]);
  });
});
