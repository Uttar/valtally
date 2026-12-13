import { expect, it } from 'vitest';
import { calendarCutoff, pace, monthlyPoints, monthlyGuide } from './pace.js';
it('compares the same cutoff with even and dated-payment baselines, including paid occurrences', () => {
  const time = calendarCutoff('2026-04', 'Europe/Paris', '2026-04-15T22:00:00.000Z');
  const payments = [
    { date: '2026-04-01', amount: 100000n },
    { date: '2026-04-05', amount: 4000n },
    { date: '2026-04-10', amount: 2000n },
    { date: '2026-04-25', amount: 4000n },
  ];
  expect(time.numerator * 2n).toBe(time.denominator);
  expect(pace(200000n, 150000n, time, 'even', payments)).toMatchObject({
    expected: 100000n,
    remaining: 50000n,
    deviation: 50000n,
  });
  expect(pace(200000n, 150000n, time, 'payments', payments)).toMatchObject({
    expected: 151000n,
    remaining: 50000n,
    deviation: -1000n,
  });
});
it('handles refunds, zero/equal/over limits and scheduled amounts above plan without negative variable spending', () => {
  const time = calendarCutoff('2026-04', 'UTC', '2026-04-30T23:59:59.999Z');
  expect(pace(0n, 0n, time, 'even', []).used).toBeNull();
  expect(pace(0n, 1n, time, 'even', []).over).toBe(true);
  expect(pace(100n, 100n, time, 'even', []).over).toBe(false);
  expect(pace(100n, -20n, time, 'even', []).remaining).toBe(120n);
  expect(pace(100n, 80n, time, 'payments', [{ date: '2026-04-01', amount: 120n }])).toMatchObject({
    expected: 120n,
    conflict: true,
  });
});
it('keeps calendar time and future actual distinct, including leap days and DST', () => {
  expect(calendarCutoff('2024-02', 'UTC', '2024-03-01T00:00:00Z').days).toBe(29);
  const future = calendarCutoff('2026-05', 'Europe/Paris', '2026-04-15T12:00:00Z');
  expect(future.numerator).toBe(0n);
  expect(monthlyPoints(10000n, [], future, 'even', []).every((p) => p.actual === null)).toBe(true);
  const cutoff = calendarCutoff('2026-03', 'Europe/Paris', '2026-03-29T10:00:00Z');
  expect(cutoff.numerator).toBe(BigInt(28 * 86400000 + 12 * 3600000));
});
it('daily terminal actual equals the aggregate, stops at cutoff and allows a rising refund line', () => {
  const time = calendarCutoff('2026-04', 'UTC', '2026-04-03T12:00:00Z');
  const points = monthlyPoints(
    10000n,
    [
      { date: '2026-04-01', amount: 5000n },
      { date: '2026-04-03', amount: -1000n },
    ],
    time,
    'even',
    [],
  );
  expect(points.find((p) => p.date === '2026-04-03')?.actual).toBe(6000n);
  expect(points.find((p) => p.date === '2026-04-04')?.actual).toBeNull();
  expect(points[0]?.actual).toBe(10000n);
});

it('draws the payment guide as the even line when no fixed payments exist', () => {
  const time = calendarCutoff('2026-04', 'UTC', '2026-04-15T12:00:00Z');
  expect(monthlyGuide(200000n, time, 'payments', [])).toEqual(
    monthlyGuide(200000n, time, 'even', []),
  );
  expect(
    monthlyGuide(200000n, time, 'payments', [{ date: '2026-04-10', amount: 100000n }]),
  ).toEqual([
    { day: 0, expected: 200000n },
    { day: 9, expected: 170000n },
    { day: 9, expected: 70000n },
    { day: 30, expected: 0n },
  ]);
});
