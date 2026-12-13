import { describe, expect, it } from 'vitest';

import { PROBLEM_CONTENT_TYPE, fieldIssues, problem } from './problem.js';

const CORRELATION_ID = '00000000-0000-4000-8000-000000000000';

describe('Problem Details bodies', () => {
  it('is served as application/problem+json', () => {
    expect(PROBLEM_CONTENT_TYPE).toBe('application/problem+json');
  });

  it('carries a stable code, the status, and the correlation identifier', () => {
    const body = problem(409, 'bootstrap_closed', CORRELATION_ID);

    expect(body).toEqual({
      type: 'about:blank',
      title: 'Conflict',
      status: 409,
      code: 'bootstrap_closed',
      correlation_id: CORRELATION_ID,
    });
  });

  it('adds field errors only when there are some', () => {
    const body = problem(422, 'validation_failed', CORRELATION_ID, [
      { pointer: '/username', code: 'invalid' },
    ]);

    expect(body.errors).toEqual([{ pointer: '/username', code: 'invalid' }]);
  });

  it('exposes no key beyond the documented contract', () => {
    const keys = Object.keys(problem(500, 'internal_error', CORRELATION_ID)).sort();

    expect(keys).toEqual(['code', 'correlation_id', 'status', 'title', 'type']);
  });

  it('titles every status this slice can emit', () => {
    const titles = [400, 401, 403, 404, 409, 413, 415, 422, 429, 500].map(
      (status) => problem(status, 'code', CORRELATION_ID).title,
    );

    expect(titles).toEqual([
      'Bad Request',
      'Unauthorized',
      'Forbidden',
      'Not Found',
      'Conflict',
      'Content Too Large',
      'Unsupported Media Type',
      'Unprocessable Content',
      'Too Many Requests',
      'Internal Server Error',
    ]);
  });
});

describe('field errors derived from schema validation', () => {
  it('points at a missing property by name', () => {
    expect(
      fieldIssues([
        { instancePath: '', keyword: 'required', params: { missingProperty: 'username' } },
      ]),
    ).toEqual([{ pointer: '/username', code: 'required' }]);
  });

  it('keeps the pointer of a property that is present but unacceptable', () => {
    expect(fieldIssues([{ instancePath: '/password', keyword: 'minLength', params: {} }])).toEqual([
      { pointer: '/password', code: 'invalid' },
    ]);
  });

  it('reports an unexpected property against the property itself', () => {
    expect(
      fieldIssues([
        {
          instancePath: '',
          keyword: 'additionalProperties',
          params: { additionalProperty: 'role' },
        },
      ]),
    ).toEqual([{ pointer: '/role', code: 'unexpected' }]);
  });

  it('never copies validator prose into the contract', () => {
    const issues = fieldIssues([
      {
        instancePath: '/username',
        keyword: 'pattern',
        params: { pattern: '^[a-z]+$' },
        message: 'must match pattern "^[a-z]+$"',
      },
    ]);

    expect(issues).toEqual([{ pointer: '/username', code: 'invalid' }]);
  });

  it('produces nothing when the validator supplied nothing', () => {
    expect(fieldIssues(undefined)).toEqual([]);
  });
});
