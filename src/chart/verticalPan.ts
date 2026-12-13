import type { AxisRange, Chart } from 'klinecharts';

const CANDLE_PANE = 'candle_pane';
/** Pixels the pointer must travel before a drag counts as a vertical pan. */
const THRESHOLD = 3;

export interface VerticalPan {
  /** Back to the automatic price range. */
  reset(): void;
  /** Current shift as a fraction of the visible price range. */
  offset(): number;
  /** Tell the pan that a drawing is being dragged so it stays out of the way. */
  setOverlayBusy(busy: boolean): void;
  dispose(): void;
}

/** Shift a range by a fraction of its own size. */
export function shiftRange(range: AxisRange, fraction: number): AxisRange {
  if (!fraction) return range;
  const d = range.range * fraction;
  const r = range.realRange * fraction;
  return {
    ...range,
    from: range.from + d,
    to: range.to + d,
    realFrom: range.realFrom + r,
    realTo: range.realTo + r,
    displayFrom: range.displayFrom + d,
    displayTo: range.displayTo + d,
  };
}

/**
 * TradingView style panning: dragging the plot up or down moves the chart without
 * changing the price scale. Dragging sideways still scrolls time. Double click
 * the price axis to go back to the automatic range.
 */
export function enableVerticalPan(chart: Chart, host: HTMLElement): VerticalPan {
  let offset = 0;
  let overlayBusy = false;
  let startY = 0;
  let lastY = 0;
  let active = false;
  let panning = false;

  chart.overrideYAxis({
    paneId: CANDLE_PANE,
    createRange: ({ defaultRange }) => shiftRange(defaultRange, offset),
  });
  const refresh = (): void => chart.resize();

  const inBox = (e: MouseEvent, part: 'main' | 'yAxis'): boolean => {
    const box = chart.getSize(CANDLE_PANE, part);
    if (!box) return false;
    const host_ = host.getBoundingClientRect();
    const x = e.clientX - host_.left;
    const y = e.clientY - host_.top;
    return x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height;
  };

  const down = (e: PointerEvent): void => {
    if (e.button !== 0 || !inBox(e, 'main')) return;
    active = true;
    panning = false;
    startY = lastY = e.clientY;
  };
  const move = (e: PointerEvent): void => {
    if (!active || overlayBusy || !(e.buttons & 1)) return;
    if (!panning) {
      if (Math.abs(e.clientY - startY) < THRESHOLD) return;
      panning = true;
    }
    const height = chart.getSize(CANDLE_PANE, 'main')?.height ?? 0;
    if (height <= 0) return;
    offset += (e.clientY - lastY) / height;
    lastY = e.clientY;
    refresh();
  };
  const up = (): void => {
    active = false;
    panning = false;
  };
  const dbl = (e: MouseEvent): void => {
    if (offset === 0 || !inBox(e, 'yAxis')) return;
    offset = 0;
    refresh();
  };

  host.addEventListener('pointerdown', down);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  host.addEventListener('dblclick', dbl);

  return {
    reset() {
      if (offset === 0) return;
      offset = 0;
      refresh();
    },
    offset: () => offset,
    setOverlayBusy(busy) {
      overlayBusy = busy;
    },
    dispose() {
      host.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      host.removeEventListener('dblclick', dbl);
    },
  };
}
