import { expect, it } from 'vitest';
import { ApiProblem } from '../api/http.js';
import { retryHistoricalWrite } from './historical-rates.js';

it('retains historical mutation identity on uncertain failures and unlocks terminal rejections', () => {
  expect(retryHistoricalWrite(new TypeError('synthetic transport'))).toBe(true);
  for (const status of [408, 429, 500, 503])
    expect(retryHistoricalWrite(new ApiProblem(status, 'unexpected_error', '', []))).toBe(true);
  expect(retryHistoricalWrite(new ApiProblem(409, 'idempotency_in_progress', '', []))).toBe(true);
  for (const status of [400, 401, 403, 404, 409, 412, 422])
    expect(retryHistoricalWrite(new ApiProblem(status, 'validation_failed', '', []))).toBe(false);
});
