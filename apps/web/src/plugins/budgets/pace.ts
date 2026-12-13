export interface DatedAmount {
  date: string;
  amount: bigint;
}
export function calendarCutoff(month: string, timezone: string, cutoff: string) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(cutoff));
  const part = (kind: string) => parts.find((p) => p.type === kind)!.value;
  const today = `${part('year')}-${part('month')}-${part('day')}`;
  const end = new Date(`${month}-01T00:00:00Z`);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const days = end.getUTCDate();
  const denominator = BigInt(days) * 86400000n;
  const elapsed =
    BigInt(Number(part('day')) - 1) * 86400000n +
    BigInt(
      Number(part('hour')) * 3600000 +
        Number(part('minute')) * 60000 +
        Number(part('second')) * 1000 +
        new Date(cutoff).getUTCMilliseconds(),
    );
  const numerator =
    month < today.slice(0, 7) ? denominator : month > today.slice(0, 7) ? 0n : elapsed;
  return { month, today, days, numerator, denominator, future: month > today.slice(0, 7) };
}
/** Exact rational multiplication rounded half even at the displayed atomic scale. */
export function fractionOf(value: bigint, numerator: bigint, denominator: bigint) {
  const product = value * numerator,
    sign = product < 0n ? -1n : 1n,
    magnitude = product * sign;
  const quotient = magnitude / denominator,
    remainder = magnitude % denominator;
  return (
    sign *
    (quotient +
      (remainder * 2n > denominator || (remainder * 2n === denominator && quotient % 2n !== 0n)
        ? 1n
        : 0n))
  );
}
export function pace(
  plan: bigint,
  actual: bigint,
  time: ReturnType<typeof calendarCutoff>,
  baseline: 'even' | 'payments',
  payments: readonly DatedAmount[],
) {
  const fixed = baseline === 'payments' ? payments.reduce((n, p) => n + p.amount, 0n) : 0n;
  const variable = plan > fixed ? plan - fixed : 0n;
  const due =
    baseline === 'payments'
      ? payments.filter((p) => p.date <= time.today).reduce((n, p) => n + p.amount, 0n)
      : 0n;
  const expected =
    baseline === 'even'
      ? fractionOf(plan, time.numerator, time.denominator)
      : fractionOf(variable, time.numerator, time.denominator) + due;
  return {
    expected,
    remaining: plan - actual,
    deviation: actual - expected,
    over: actual > plan,
    conflict: fixed > plan,
    used: plan > 0n ? Number((actual * 10000n) / plan) / 10000 : null,
    time: Number((time.numerator * 10000n) / time.denominator) / 10000,
  };
}
export function monthlyPoints(
  plan: bigint,
  flows: readonly DatedAmount[],
  time: ReturnType<typeof calendarCutoff>,
  baseline: 'even' | 'payments',
  payments: readonly DatedAmount[],
) {
  let actual = 0n;
  const points = [
    { date: `${time.month}-01`, day: 0, actual: time.future ? null : plan, expected: plan },
  ];
  for (let day = 1; day <= time.days; day++) {
    const date = `${time.month}-${String(day).padStart(2, '0')}`;
    const numerator =
      date < time.today
        ? BigInt(day) * 86400000n
        : date === time.today
          ? time.numerator
          : BigInt(day) * 86400000n;
    actual += flows.filter((flow) => flow.date === date).reduce((n, flow) => n + flow.amount, 0n);
    const expected = pace(
      plan,
      actual,
      { ...time, today: date, numerator },
      baseline,
      payments,
    ).expected;
    const x = date === time.today ? Number(time.numerator) / 86400000 : day;
    points.push({
      date,
      day: x,
      actual: date > time.today ? null : plan - actual,
      expected: plan - expected,
    });
  }
  return points;
}
/** Linear variable allowance with vertical jumps only at scheduled calendar dates. */
export function monthlyGuide(
  plan: bigint,
  time: ReturnType<typeof calendarCutoff>,
  baseline: 'even' | 'payments',
  payments: readonly DatedAmount[],
) {
  const fixed = baseline === 'payments' ? payments.reduce((n, p) => n + p.amount, 0n) : 0n;
  const variable = plan > fixed ? plan - fixed : 0n;
  const points = [{ day: 0, expected: plan }];
  let due = 0n;
  if (baseline === 'payments')
    for (let day = 1; day <= time.days; day++) {
      const date = `${time.month}-${String(day).padStart(2, '0')}`;
      const amount = payments.filter((p) => p.date === date).reduce((n, p) => n + p.amount, 0n);
      if (amount === 0n) continue;
      const before = plan - fractionOf(variable, BigInt(day - 1), BigInt(time.days)) - due;
      points.push({ day: day - 1, expected: before });
      due += amount;
      points.push({ day: day - 1, expected: before - amount });
    }
  points.push({ day: time.days, expected: plan - variable - due });
  return points;
}
