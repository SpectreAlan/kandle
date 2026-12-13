import { describe, expect, it } from 'vitest';
import type { AxisRange } from 'klinecharts';
import { shiftRange } from '../src/chart/verticalPan';

const range: AxisRange = {
  from: 100, to: 200, range: 100,
  realFrom: 100, realTo: 200, realRange: 100,
  displayFrom: 100, displayTo: 200, displayRange: 100,
};

describe('shiftRange', () => {
  it('returns the same range when there is no shift', () => {
    expect(shiftRange(range, 0)).toBe(range);
  });

  it('moves both ends by a fraction of the range and keeps the span', () => {
    const r = shiftRange(range, 0.25);
    expect([r.from, r.to]).toEqual([125, 225]);
    expect([r.realFrom, r.realTo]).toEqual([125, 225]);
    expect([r.displayFrom, r.displayTo]).toEqual([125, 225]);
    expect(r.range).toBe(100);
  });

  it('shifts down for a negative fraction', () => {
    const r = shiftRange(range, -0.5);
    expect([r.from, r.to]).toEqual([50, 150]);
  });
});
