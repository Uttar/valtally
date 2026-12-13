import { addUsageCount } from './operator-usage.js';
import { expect, it } from 'vitest';
import { selectDirectory } from './operator-monitoring.js';
import type { DirectoryUser } from '../../operator-directory.js';
const now = Date.parse('2026-09-27T12:00:00Z');
const user = (subject: string, patch: Partial<DirectoryUser> = {}): DirectoryUser => ({
  subject,
  email: `${subject}@example.invalid`,
  name: null,
  registered_at: new Date(now).toISOString(),
  email_verified: true,
  enabled: true,
  internal: false,
  ...patch,
});
const query = { search: '', offset: 0, cohort: 'customers' as const, status: 'all' as const };
it('keeps registration counts distinct from app admission and excludes explicitly marked staff', () => {
  const result = selectDirectory(
    [
      user('new'),
      user('old', { registered_at: '2020-01-01T00:00:00Z' }),
      user('staff', { internal: true }),
      user('unknown', { registered_at: null, email_verified: false }),
    ],
    query,
    new Set(['old', 'staff']),
    now,
  );
  expect(result.summary).toEqual({
    registered: 3,
    verified: 2,
    new_7_days: 1,
    new_30_days: 1,
    admitted: 1,
    unknown_registration: 1,
  });
});
it('searches mutable email without changing stable identity and pages deterministically', () => {
  const users = Array.from({ length: 75 }, (_, i) => user(`subject-${String(i).padStart(3, '0')}`));
  expect(selectDirectory(users, { ...query, offset: 50 }, new Set(), now).page).toHaveLength(25);
  const result = selectDirectory(
    [user('stable', { email: 'changed@example.invalid' })],
    { ...query, search: 'CHANGED@' },
    new Set(),
    now,
  );
  expect(result.page[0]?.subject).toBe('stable');
  expect(
    selectDirectory(
      users,
      { ...query, status: 'not_admitted' },
      new Set(users.map((u) => u.subject)),
      now,
    ).filtered_total,
  ).toBe(0);
});

it('refuses unsafe usage counts instead of rounding or silently truncating totals', () => {
  expect(addUsageCount(3, '9007199254740988')).toBe(Number.MAX_SAFE_INTEGER);
  expect(() => addUsageCount(3, '9007199254740989')).toThrow('operator_usage_unavailable');
  expect(() => addUsageCount(0, '-1')).toThrow('operator_usage_unavailable');
});
