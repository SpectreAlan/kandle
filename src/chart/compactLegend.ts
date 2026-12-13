import type { DeepPartial, Styles } from 'klinecharts';

/** Phone width, where the indicator legends are smaller so they fit on fewer lines. */
export const NARROW_CHART = '(max-width: 600px)';

/** Smaller legend text for narrow screens, so a short pane is not covered by a wrapped legend. */
export function compactLegend(narrow: boolean): DeepPartial<Styles> {
  if (!narrow) return {};
  const text = { size: 10, marginRight: 4 };
  return { indicator: { tooltip: { title: text, legend: text } } };
}
