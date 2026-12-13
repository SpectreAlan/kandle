import { describe, expect, it } from 'vitest';
import { compactLegend, NARROW_CHART } from '../src/chart/compactLegend';

describe('compactLegend', () => {
  it('leaves the styles alone on wide screens', () => {
    expect(compactLegend(false)).toEqual({});
  });

  it('shrinks indicator title and legend text on narrow screens', () => {
    const tooltip = compactLegend(true).indicator?.tooltip;
    expect(tooltip?.title?.size).toBe(10);
    expect(tooltip?.legend?.size).toBe(10);
    expect(tooltip?.legend?.marginRight).toBe(4);
  });

  it('uses a phone width query', () => {
    expect(NARROW_CHART).toBe('(max-width: 600px)');
  });
});
