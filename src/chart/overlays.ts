import { registerOverlay, type OverlayFigure } from 'klinecharts';

export interface DrawingTool {
  /** Chart engine overlay name. */
  overlay: string;
  label: string;
  /** KeyboardEvent.code used with Alt. */
  shortcut?: string;
  icon: string;
}

const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const DRAWING_TOOLS: readonly DrawingTool[] = [
  { overlay: 'segment', label: 'Trend line', shortcut: 'KeyT', icon: svg('<path d="M4 19 20 5"/><circle cx="4" cy="19" r="1.6" fill="currentColor"/><circle cx="20" cy="5" r="1.6" fill="currentColor"/>') },
  { overlay: 'rayLine', label: 'Ray', shortcut: 'KeyR', icon: svg('<path d="M4 18 21 6"/><circle cx="4" cy="18" r="1.6" fill="currentColor"/>') },
  { overlay: 'straightLine', label: 'Extended line', icon: svg('<path d="M2 19 22 5"/>') },
  { overlay: 'horizontalStraightLine', label: 'Horizontal line', shortcut: 'KeyH', icon: svg('<path d="M2 12h20"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/>') },
  { overlay: 'horizontalRayLine', label: 'Horizontal ray', icon: svg('<path d="M6 12h16"/><circle cx="6" cy="12" r="1.6" fill="currentColor"/>') },
  { overlay: 'verticalStraightLine', label: 'Vertical line', shortcut: 'KeyV', icon: svg('<path d="M12 2v20"/>') },
  { overlay: 'parallelStraightLine', label: 'Parallel channel', icon: svg('<path d="M3 16 17 4M7 20 21 8"/>') },
  { overlay: 'rectangle', label: 'Rectangle', shortcut: 'KeyB', icon: svg('<rect x="4" y="6" width="16" height="12" rx="1"/>') },
  { overlay: 'fibRetracement', label: 'Fibonacci retracement', shortcut: 'KeyF', icon: svg('<path d="M3 5h18M3 10h18M3 14h18M3 19h18" stroke-dasharray="2 2"/><path d="M5 19 19 5"/>') },
  { overlay: 'priceRange', label: 'Price range', shortcut: 'KeyP', icon: svg('<path d="M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4"/><path d="M4 4h16M4 20h16" opacity=".5"/>') },
  { overlay: 'textNote', label: 'Text note', shortcut: 'KeyN', icon: svg('<path d="M6 6h12M12 6v13M9 19h6"/>') },
  { overlay: 'priceLine', label: 'Price label', icon: svg('<path d="M3 14h12"/><path d="M15 10h6v8h-6z"/>') },
];

const ACCENT = '#2f80ed';

const FIB_LEVELS: Array<[number, string]> = [
  [0, 'rgb(138, 146, 158)'],
  [0.236, 'rgb(242, 54, 69)'],
  [0.382, 'rgb(255, 152, 0)'],
  [0.5, 'rgb(76, 175, 80)'],
  [0.618, 'rgb(8, 153, 129)'],
  [0.786, 'rgb(47, 128, 237)'],
  [1, 'rgb(138, 146, 158)'],
];

const PERIOD_MS: Record<string, number> = {
  second: 1000,
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 604_800_000,
};

/** Bars between two timestamps for the chart's current period (data indexes are unreliable off-screen). */
function barsBetween(a: number | undefined, b: number | undefined, period: { type: string; span: number } | null): number {
  if (a === undefined || b === undefined || !period) return 0;
  const unit = PERIOD_MS[period.type];
  if (!unit) return 0;
  return Math.round((b - a) / (unit * period.span));
}

let registered = false;

/** Registers drawing overlays that the chart engine does not ship. Safe to call more than once. */
export function registerCustomOverlays(): void {
  if (registered) return;
  registered = true;

  registerOverlay({
    name: 'rectangle',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates }): OverlayFigure[] => {
      if (coordinates.length < 2) return [];
      const [a, b] = coordinates;
      return [
        {
          type: 'rect',
          attrs: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) },
          styles: { style: 'stroke_fill', color: 'rgba(47, 128, 237, 0.14)', borderColor: ACCENT, borderSize: 1 },
        },
      ];
    },
  });

  registerOverlay({
    name: 'fibRetracement',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates, overlay, bounding, chart }): OverlayFigure[] => {
      if (coordinates.length < 2) return [];
      const [a, b] = coordinates;
      const v1 = overlay.points[0]?.value;
      const v2 = overlay.points[1]?.value;
      if (v1 === undefined || v2 === undefined) return [];
      const precision = chart.getSymbol()?.pricePrecision ?? 2;
      const startX = Math.min(a.x, b.x);
      const figures: OverlayFigure[] = [
        { type: 'line', attrs: { coordinates: [a, b] }, styles: { style: 'dashed', color: 'rgba(138, 146, 158, 0.7)' } },
      ];
      FIB_LEVELS.forEach(([level, color], i) => {
        // Level 0 sits at the second point (the move's end), level 1 at the first.
        const y = b.y + (a.y - b.y) * level;
        const value = v2 + (v1 - v2) * level;
        const next = FIB_LEVELS[i + 1];
        if (next) {
          const y2 = b.y + (a.y - b.y) * next[0];
          figures.push({
            type: 'rect',
            ignoreEvent: true,
            attrs: { x: startX, y: Math.min(y, y2), width: Math.max(0, bounding.width - startX), height: Math.abs(y2 - y) },
            styles: { style: 'fill', color: color.replace('rgb(', 'rgba(').replace(')', ', 0.06)') },
          });
        }
        figures.push({
          type: 'line',
          attrs: { coordinates: [{ x: startX, y }, { x: bounding.width, y }] },
          styles: { color, size: 1 },
        });
        figures.push({
          type: 'text',
          ignoreEvent: true,
          attrs: { x: startX + 4, y: y - 2, text: `${level} (${value.toFixed(precision)})`, align: 'left', baseline: 'bottom' },
          styles: { color, size: 11, backgroundColor: 'transparent', paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0, borderSize: 0 },
        });
      });
      return figures;
    },
  });

  registerOverlay<{ text?: string }>({
    name: 'textNote',
    totalStep: 2,
    needDefaultPointFigure: false,
    createPointFigures: ({ coordinates, overlay }): OverlayFigure[] => {
      if (coordinates.length < 1) return [];
      const text = overlay.extendData?.text || 'Note';
      const { x, y } = coordinates[0];
      return [
        {
          type: 'text',
          attrs: { x, y, text, align: 'left', baseline: 'middle' },
          styles: {
            color: '#ffffff',
            size: 13,
            backgroundColor: ACCENT,
            borderRadius: 4,
            paddingLeft: 8,
            paddingRight: 8,
            paddingTop: 5,
            paddingBottom: 5,
          },
        },
      ];
    },
  });

registerOverlay<{
    label?: string;
    labelPrefix?: string;
    labelDelta?: string;
    labelCountdown?: string;
    deltaColor?: string;
    color?: string;
    labelOffset?: number;
    labelRightOffset?: number;
  }>({
    name: 'periodTargetRay',
    totalStep: 1,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates, overlay, bounding }): OverlayFigure[] => {
      if (coordinates.length < 1) return [];
      const { y } = coordinates[0];
      const color = overlay.extendData?.color ?? ACCENT;
      const label = overlay.extendData?.label ?? 'Target';
      const labelY = y - (overlay.extendData?.labelOffset ?? 8);
      const labelX = bounding.width - 8 - (overlay.extendData?.labelRightOffset ?? 0);
      const prefix = overlay.extendData?.labelPrefix;
      const delta = overlay.extendData?.labelDelta;
      const countdown = overlay.extendData?.labelCountdown;
      const textWidth = (text: string) => Array.from(text).reduce((sum, char) => sum + (char.charCodeAt(0) > 0xff ? 11 : 6.5), 0);
      const rightPadding = 6;
      const countdownRight = labelX - rightPadding;
      const deltaRight = countdown ? countdownRight - textWidth(countdown) : countdownRight;
      const prefixRight = prefix ? deltaRight - (delta ? textWidth(delta) : 0) : deltaRight;
      const figures: OverlayFigure[] = [
        { type: 'line', attrs: { coordinates: [{ x: 0, y }, { x: bounding.width, y }] }, styles: { color, size: 1 } },
        { type: 'line', ignoreEvent: true, attrs: { coordinates: [{ x: labelX, y }, { x: labelX, y: labelY + 4 }] }, styles: { color, size: 1, style: 'dotted' } },
      ];
      if (prefix) {
        const segmentStyle = { size: 11, backgroundColor: color, paddingTop: 3, paddingBottom: 3 };
        figures.push({
          type: 'text', ignoreEvent: true,
          attrs: { x: prefixRight, y: labelY, text: prefix, align: 'right', baseline: 'bottom' },
          styles: { ...segmentStyle, color: '#ffffff', paddingLeft: 6, paddingRight: 16 },
        });
        if (delta) {
          figures.push({
            type: 'text', ignoreEvent: true,
            attrs: { x: deltaRight, y: labelY, text: delta, align: 'right', baseline: 'bottom' },
            styles: { ...segmentStyle, color: overlay.extendData?.deltaColor ?? '#ffffff', paddingLeft: 6, paddingRight: 16 },
          });
        }
        if (countdown) {
          figures.push({
            type: 'text', ignoreEvent: true,
            attrs: { x: countdownRight, y: labelY, text: countdown, align: 'right', baseline: 'bottom' },
            styles: { ...segmentStyle, color: '#ffffff', paddingLeft: 6, paddingRight: 6 },
          });
        }
      } else {
        figures.push({
          type: 'text', ignoreEvent: true,
          attrs: { x: labelX, y: labelY, text: label, align: 'right', baseline: 'bottom' },
          styles: { color: '#ffffff', size: 11, backgroundColor: color, borderRadius: 3, paddingLeft: 6, paddingRight: 6, paddingTop: 3, paddingBottom: 3 },
        });
      }
      return figures;
    },
  });

  registerOverlay<{ lines?: Array<{ label: string; color: string; delta?: string; trailing?: string; valueColor?: string }> }>({
    name: 'periodTargetSummary',
    totalStep: 1,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, overlay, bounding }): OverlayFigure[] => {
      const lines = overlay.extendData?.lines ?? [];
      if (coordinates.length < 1 || lines.length === 0) return [];
      const point = coordinates[0];
      const fontSize = 10;
      const rowHeight = 18;
      const padding = 7;
      const textWidth = (value: string) => Array.from(value).reduce((sum, char) => sum + (char.charCodeAt(0) > 0xff ? fontSize : fontSize * 0.6), 0);
      const width = Math.max(...lines.map((line) => textWidth(`${line.label}${line.trailing ?? ''}${line.delta ?? ''}`) + 25)) + padding * 2;
      const height = lines.length * rowHeight + padding * 2;
      const x = Math.max(4, Math.min(point.x + 10, bounding.width - width - 4));
      const y = Math.max(4, Math.min(point.y - height / 2, bounding.height - height - 4));
      const figures: OverlayFigure[] = [
        {
          type: 'rect',
          ignoreEvent: true,
          attrs: { x, y, width, height },
          styles: { style: 'fill', color: '#ffffff' },
        },
        {
          type: 'rect',
          ignoreEvent: true,
          attrs: { x, y, width, height },
          styles: { style: 'stroke', color: 'rgba(15, 17, 21, 0.25)', size: 1 },
        },
      ];
      lines.forEach((line, index) => {
        const rowY = y + padding + index * rowHeight;
        figures.push({
          type: 'rect',
          ignoreEvent: true,
          attrs: { x: x + 3, y: rowY + 4, width: 3, height: 10 },
          styles: { style: 'fill', color: line.color },
        });
        const textStyle = { size: fontSize, backgroundColor: 'transparent', borderSize: 0, paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0 };
        const textX = x + 12;
        const textY = rowY + rowHeight / 2;
        figures.push({
          type: 'text', ignoreEvent: true,
          attrs: { x: textX, y: textY, text: line.label, align: 'left', baseline: 'middle' },
          styles: { ...textStyle, color: '#111111' },
        });
        if (line.trailing) {
          figures.push({
            type: 'text', ignoreEvent: true,
            attrs: { x: textX + textWidth(line.label), y: textY, text: line.trailing, align: 'left', baseline: 'middle' },
            styles: { ...textStyle, color: '#111111' },
          });
        }
        if (line.delta) {
          figures.push({
            type: 'text', ignoreEvent: true,
            attrs: { x: x + width - padding - 7, y: textY, text: line.delta, align: 'right', baseline: 'middle' },
            styles: { ...textStyle, color: line.valueColor ?? '#111111' },
          });
        }
        if (index > 0) {
          figures.push({
            type: 'line',
            ignoreEvent: true,
            attrs: { coordinates: [{ x: x + 7, y: rowY }, { x: x + width - 7, y: rowY }] },
            styles: { color: 'rgba(15, 17, 21, 0.12)', size: 1 },
          });
        }
      });
      return figures;
    },
  });

  registerOverlay({
    name: 'priceRange',
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates, overlay, chart }): OverlayFigure[] => {
      if (coordinates.length < 2) return [];
      const [a, b] = coordinates;
      const [p1, p2] = overlay.points;
      const v1 = p1?.value;
      const v2 = p2?.value;
      if (v1 === undefined || v2 === undefined) return [];
      const diff = v2 - v1;
      const pct = v1 !== 0 ? (diff / v1) * 100 : 0;
      const bars = barsBetween(p1.timestamp, p2.timestamp, chart.getPeriod());
      const up = diff >= 0;
      const color = up ? '34, 171, 148' : '242, 54, 69';
      const precision = chart.getSymbol()?.pricePrecision ?? 2;
      const left = Math.min(a.x, b.x);
      const right = Math.max(a.x, b.x);
      const midX = (left + right) / 2;
      const sign = up ? '+' : '';
      const label = `${sign}${diff.toFixed(precision)} (${sign}${pct.toFixed(2)}%)  ${Math.abs(bars)} bars`;
      const arrowY = b.y;
      const dir = b.y < a.y ? 1 : -1;
      return [
        {
          type: 'rect',
          attrs: { x: left, y: Math.min(a.y, b.y), width: Math.max(1, right - left), height: Math.abs(b.y - a.y) },
          styles: { style: 'fill', color: `rgba(${color}, 0.16)` },
        },
        {
          type: 'line',
          attrs: { coordinates: [{ x: midX, y: a.y }, { x: midX, y: b.y }] },
          styles: { color: `rgb(${color})`, size: 1 },
        },
        {
          type: 'polygon',
          attrs: {
            coordinates: [
              { x: midX, y: arrowY },
              { x: midX - 5, y: arrowY + 7 * dir },
              { x: midX + 5, y: arrowY + 7 * dir },
            ],
          },
          styles: { style: 'fill', color: `rgb(${color})` },
        },
        {
          type: 'text',
          ignoreEvent: true,
          attrs: { x: midX, y: b.y - 8 * dir, text: label, align: 'center', baseline: dir === 1 ? 'bottom' : 'top' },
          styles: {
            color: '#ffffff',
            size: 12,
            backgroundColor: `rgb(${color})`,
            borderRadius: 3,
            paddingLeft: 6,
            paddingRight: 6,
            paddingTop: 3,
            paddingBottom: 3,
          },
        },
      ];
    },
  });
}
