import { describe, expect, it } from 'vitest';
import { chartAtoms, chartQuantity, chartScale } from '../plugins/reports/charts.js';

describe('exact report table differences', () => {
  it('keeps negative subunits and quantities above the safe integer range exact', () => {
    expect(chartQuantity(chartAtoms('0.1', 2) - chartAtoms('0.3', 2), 2)).toBe('-0.2');
    expect(chartQuantity(chartAtoms('9007199254740993.01', 2) - chartAtoms('0.02', 2), 2)).toBe(
      '9007199254740992.99',
    );
    expect(chartQuantity(-1n, 8)).toBe('-0.00000001');
    expect(chartQuantity(0n, 2)).toBe('0');
    expect(chartQuantity(-12n, 0)).toBe('-12');
  });
});

it('bounds every bar with evenly spaced exact axis ticks', () => {
  for (const maximum of [0n, 1n, 5n, 12345n, 900719925474099301n]) {
    const ticks = chartScale(maximum);
    expect(ticks[0]! >= maximum).toBe(true);
    expect(ticks[4]).toBe(0n);
    for (let i = 1; i < ticks.length; i++) expect(ticks[i - 1]! - ticks[i]!).toBe(ticks[3]);
  }
});
