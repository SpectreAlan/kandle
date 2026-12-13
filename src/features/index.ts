import type { Chart, DataLoader, DeepPartial, Styles } from 'klinecharts';
import './features.css';
import { BridgeClient } from '../agent/client';
import { createHandlers, dispatch, type HostEnv, type PaneLike } from '../agent/handlers';
import { createAgentPanel } from '../agent/panel';
import type { ChartStyle } from '../chart/chartStyle';
import type { CompareReport } from '../compare/controller';
import type { CompareSymbol } from '../compare/series';
import { AlertEngine, type Alert, type AlertKind, type TickContext } from '../alerts/engine';
import { ensureNotificationPermission, playAlertSound, showSystemNotification, unlockAudioOnGesture } from '../alerts/notify';
import { createAlertsPanel } from '../alerts/panel';
import { APP } from '../config';
import { SOURCES, getSource, loadSymbols } from '../data/sources';
import { getTimeframe, TIMEFRAMES, type TimeframeId } from '../data/timeframes';
import type { Candle, SymbolMeta } from '../data/types';
import { LayoutManager } from '../layout/manager';
import type { PaneHandle } from '../layout/pane';
import { ReplayController } from '../replay/controller';
import { SwitchingLoader } from '../replay/loader';
import type { ScriptRecord } from '../script/persist';
import { applyRange, createShareControl, createSharedBanner, makeEmbedLink, makeShareLink, readRange } from '../share';
import { parseInclude, type ChartSnapshot } from '../share/codec';
import { parseEmbedOptions } from '../share/embed';
import type { SharedView } from '../share/view';
import type { DrawingRecord, KeyValueStorage, Theme } from '../store/layout';
import { h, isTypingTarget } from '../ui/dom';
import { topModal } from '../ui/modal';
import type { ActiveIndicator } from '../ui/indicatorPanel';
import type { TopbarFit } from '../ui/topbarFit';
import { createWatchlist } from '../watchlist';

/** The public parts of App these features use. */
export interface FeatureApp {
  toast(message: string, kind?: 'info' | 'error'): void;
  setSymbol(sourceId: string, meta: SymbolMeta): void;
  setTimeframe(id: TimeframeId): void;
  addIndicator(name: string, params?: number[]): string | null;
  removeIndicator(id: string): void;
  chartStyle(): ChartStyle;
  setChartStyle(change: Partial<ChartStyle>): ChartStyle;
  compareReport(): CompareReport[];
  addCompare(item: CompareSymbol): Promise<{ report: CompareReport; scaled: boolean }>;
  removeCompare(item: CompareSymbol): boolean;
  clearCompare(): number;
}

/** Shape of window.kandle as set up by App.exposeForAutomation (plus runScript when a script engine is present). */
interface KandleApi {
  getState(): { source: string; symbol: string; timeframe: TimeframeId; theme: Theme; drawings: DrawingRecord[]; scripts?: ScriptRecord[] };
  listIndicators(): ActiveIndicator[];
  draw(name: string, points: Array<{ timestamp: number; value: number }>, text?: string): string | null | Array<string | null>;
  runScript?: (code: string, options?: string | { id?: string; inputs?: Record<string, unknown>; strategy?: Record<string, unknown> }) => unknown;
  getBacktest?: (id?: string, trades?: number) => unknown;
  [key: string]: unknown;
}

export interface FeatureDeps {
  app: FeatureApp;
  chart: Chart;
  storage: KeyValueStorage;
  root: HTMLElement;
  styles: (theme: Theme) => DeepPartial<Styles>;
  /** Moves top bar buttons into the More menu on narrow screens. */
  topbar: Pick<TopbarFit, 'add'>;
  /** A chart opened from a share link, shown until the user keeps it or goes back. */
  shared?: SharedView | null;
}

export interface Features {
  /** Wraps the main chart's live loader so replay and sync can sit in between. */
  wrapLoader(live: DataLoader): SwitchingLoader;
  /** Call for every live update of the main chart. */
  onLiveCandle(candle: Candle): void;
  /** Call after window.kandle exists. Builds the UI and connects everything. */
  start(): void;
  /** True while bar replay runs (a reload ends it). */
  replayActive(): boolean;
}

const DRAWINGS_GROUP = 'drawings';
const PERIOD_TARGETS_GROUP = 'period-targets';
const PERIOD_TARGETS_KEY = `${APP.id}:period-targets-enabled`;
const DEFAULT_RIGHT_DISTANCE = 60;
const TARGETS_RIGHT_DISTANCE = 340;
// Align Binance daily targets to 01:00 Beijing, the expiry boundary in the user's reference.
const BINANCE_DAILY_TIMEZONE = '7';
const BINANCE_DAILY_OFFSET_MS = 7 * 60 * 60 * 1000;
const PERIOD_TARGETS: Array<{ timeframe: TimeframeId; label: string; color: string }> = [
  { timeframe: '5m', label: '5M', color: '#2f80ed' },
  { timeframe: '15m', label: '15M', color: '#f0a32f' },
  { timeframe: '1h', label: '1H', color: '#22ab94' },
];
const TARGETS_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18"/><circle cx="7" cy="6" r="1.5" fill="currentColor"/><circle cx="15" cy="12" r="1.5" fill="currentColor"/><circle cx="10" cy="18" r="1.5" fill="currentColor"/></svg>';
const REPLAY_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.3-5.6"/><path d="M4 4v4h4"/><path d="M10.5 9v6l4.5-3z" fill="currentColor"/></svg>';

const api = (): KandleApi => {
  const value = (window as unknown as Record<string, unknown>)[APP.id] as KandleApi | undefined;
  if (!value) throw new Error('window.kandle is not ready');
  return value;
};

let paintWhileHidden = false;
let framePatched = false;
let moveFramesToTimers: () => void = () => undefined;

/**
 * The chart engine only paints on animation frames, and browsers stop those in hidden
 * tabs. While the agent bridge is on, fall back to timers in a hidden tab so agent
 * changes and screenshots still render when the user is looking at another window.
 */
function keepPaintingWhenHidden(): void {
  if (framePatched || typeof window.requestAnimationFrame !== 'function') return;
  framePatched = true;
  const native = window.requestAnimationFrame.bind(window);
  const cancelNative = window.cancelAnimationFrame.bind(window);
  // Our own ids, so a request can move from a real frame to a timer without the caller noticing.
  const pending = new Map<number, { cb: FrameRequestCallback; frame?: number; timer?: number }>();
  let nextId = 1;
  const useTimers = () => paintWhileHidden && document.hidden;
  const toTimer = (id: number) => {
    const entry = pending.get(id);
    if (!entry) return;
    if (entry.frame !== undefined) cancelNative(entry.frame);
    entry.frame = undefined;
    entry.timer = window.setTimeout(() => {
      pending.delete(id);
      entry.cb(performance.now());
    }, 16);
  };
  window.requestAnimationFrame = (cb: FrameRequestCallback): number => {
    const id = nextId++;
    const entry: { cb: FrameRequestCallback; frame?: number; timer?: number } = { cb };
    pending.set(id, entry);
    if (useTimers()) toTimer(id);
    else
      entry.frame = native((t) => {
        pending.delete(id);
        cb(t);
      });
    return id;
  };
  window.cancelAnimationFrame = (id: number): void => {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    if (entry.frame !== undefined) cancelNative(entry.frame);
    if (entry.timer !== undefined) window.clearTimeout(entry.timer);
  };
  // Frames already waiting when the tab is hidden would never run; move them to timers.
  moveFramesToTimers = () => {
    if (!useTimers()) return;
    for (const [id, entry] of pending) if (entry.frame !== undefined) toTimer(id);
  };
  document.addEventListener('visibilitychange', moveFramesToTimers);
}

// Patch before the chart is created so its first frames are tracked too. It passes
// straight through to the browser unless the bridge is on and the tab is hidden.
if (typeof window !== 'undefined') keepPaintingWhenHidden();

/**
 * Agent bridge, alerts, bar replay, multi-chart layouts and the watchlist. Kept out of app.ts
 * so the core chart stays small; App calls wrapLoader, onLiveCandle and start, nothing else.
 */
export function createFeatures(deps: FeatureDeps): Features {
  let loader: SwitchingLoader | null = null;
  const engine = new AlertEngine(deps.storage);
  let mainPane: PaneHandle | null = null;
  let replay: ReplayController | null = null;

  const theme = (): Theme => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');

  /** Indicator values and drawing positions as the chart has them right now. */
  const tickContext = (pane: PaneHandle): TickContext => ({
    drawing: (alert: Alert) => {
      if (pane.index !== 1 || !alert.drawing?.id) return null;
      const overlay = pane.chart().getOverlays({ id: alert.drawing.id })[0];
      if (!overlay || overlay.name !== alert.drawing.name) return null;
      const points = overlay.points
        .filter((p) => typeof p.timestamp === 'number' && typeof p.value === 'number')
        .map((p) => ({ timestamp: p.timestamp as number, value: p.value as number }));
      return points.length ? { name: overlay.name, points, id: overlay.id } : null;
    },
    indicatorValue: (alert: Alert) => {
      const ref = alert.indicator;
      if (!ref) return null;
      const active = pane.indicators();
      const match =
        active.find((i) => i.id === ref.id && i.name === ref.name) ??
        active.find((i) => i.name === ref.name && JSON.stringify(i.params) === JSON.stringify(ref.params ?? i.params));
      if (!match) return null;
      const ind = pane.chart().getIndicators({ id: match.id })[0];
      const result = (ind?.result ?? []) as Array<Record<string, unknown>>;
      const value = result[result.length - 1]?.[ref.line];
      return typeof value === 'number' ? value : null;
    },
  });

  const fire = (fired: ReturnType<AlertEngine['onTick']>) => {
    for (const f of fired) {
      const text = `${f.text} (${Number(f.value.toPrecision(8))})`;
      deps.app.toast(`Alert: ${text}`);
      showSystemNotification(`${APP.name} alert`, text);
      playAlertSound();
    }
  };

  const evaluate = (pane: PaneHandle, candle: Candle, kinds: readonly AlertKind[]) => {
    const info = pane.info();
    const tick = { time: candle.time, price: candle.close, high: candle.high, low: candle.low };
    fire(engine.onTick(info.source, info.symbol, tick, tickContext(pane), kinds));
  };

  /** Price and line alerts run on every update; indicator alerts wait for the engine to recompute. */
  const pendingIndicatorChecks = new Map<number, { candle: Candle; timer: ReturnType<typeof setTimeout> }>();
  let onWatchPrice: (pane: PaneHandle, candle: Candle) => void = () => undefined;
  let updatePeriodTargetChanges: (candle: Candle) => void = () => undefined;
  const onPaneCandle = (pane: PaneHandle, candle: Candle) => {
    onWatchPrice(pane, candle);
    evaluate(pane, candle, ['price', 'drawing']);
    const queued = pendingIndicatorChecks.get(pane.index);
    if (queued) {
      queued.candle = candle;
      return;
    }
    const entry = {
      candle,
      timer: setTimeout(() => {
        pendingIndicatorChecks.delete(pane.index);
        evaluate(pane, entry.candle, ['indicator']);
      }, 150),
    };
    pendingIndicatorChecks.set(pane.index, entry);
  };

  /** The banner over a shared chart, its notes, and its visible range once the bars are in. */
  const showShared = (view: SharedView) => {
    const banner = createSharedBanner({
      view,
      toast: (m, k) => deps.app.toast(m, k),
      // The same path as the editor's Add to chart: ScriptManager.add with the link's inputs and settings.
      runScript: async (script) => {
        const run = api().runScript;
        if (typeof run !== 'function') return 'this build of Kandle has no script engine';
        const res = (await run(script.source, { inputs: script.inputs, ...(script.strategy ? { strategy: script.strategy } : {}) })) as { ok?: boolean; error?: string } | undefined;
        return res?.ok ? null : (res?.error ?? 'unknown error');
      },
    });
    deps.root.querySelector('.workspace')?.before(banner);
    for (const note of view.notes) deps.app.toast(note);
    const range = view.chart.range;
    if (!range || !loader) return;
    const apply = () => void applyRange(deps.chart, range);
    if (deps.chart.getDataList().length > 0) apply();
    else loader.nextLoad(30_000).then(apply, () => undefined);
  };

  return {
    wrapLoader(live) {
      loader = new SwitchingLoader(live);
      return loader;
    },

    onLiveCandle(candle) {
      updatePeriodTargetChanges(candle);
      if (mainPane) onPaneCandle(mainPane, candle);
    },

    replayActive: () => replay?.active ?? false,

    start() {
      if (!loader) throw new Error('wrapLoader must be called before start');
      const switching = loader;
      const chart = deps.chart;
      const app = deps.app;
      unlockAudioOnGesture();

      const main: PaneHandle = {
        index: 1,
        chart: () => chart,
        loader: () => switching,
        info: () => {
          const s = api().getState();
          return { source: s.source, symbol: s.symbol, timeframe: s.timeframe };
        },
        setSymbol: (source, meta) => app.setSymbol(source, meta),
        setTimeframe: (tf) => app.setTimeframe(tf),
        addIndicator: (name, params) => app.addIndicator(name, params),
        removeIndicator: (id) => app.removeIndicator(id),
        indicators: () => api().listIndicators(),
        timeframes: () => {
          const { source, symbol } = main.info();
          return getSource(source).timeframesFor?.(symbol) ?? TIMEFRAMES.map((tf) => tf.id);
        },
        chartStyle: () => app.chartStyle(),
        setChartStyle: (change) => app.setChartStyle(change),
      };
      mainPane = main;

      const wrap = deps.root.querySelector<HTMLElement>('.chart-wrap');
      if (!wrap) throw new Error('Missing chart wrapper');
      replay = new ReplayController({
        chart: () => chart,
        loader: switching,
        container: wrap,
        context: () => main.info(),
        toast: (m, k) => app.toast(m, k),
      });
      let periodTargetsEnabled = deps.storage.getItem(PERIOD_TARGETS_KEY) !== 'false';
      let periodTargetsKey = '';
      let periodTargetsGeneration = 0;
      let periodTargetsRefreshInFlight = false;
      const lastBar = chart.getDataList().at(-1);
      let currentTargetPrice = lastBar?.close ?? null;
      let currentTargetTimestamp = lastBar?.timestamp ?? null;
      const targetPricePrecision = chart.getSymbol()?.pricePrecision ?? 2;
      let periodTargetSummaryId: string | null = null;
      let targetSpaceReserved = false;
      const reserveTargetSpace = (reserve: boolean) => {
        if (targetSpaceReserved === reserve) return;
        targetSpaceReserved = reserve;
        chart.setOffsetRightDistance(reserve ? TARGETS_RIGHT_DISTANCE : DEFAULT_RIGHT_DISTANCE);
      };
      let activeTargetOverlays: Array<{
        id: string;
        target: { timeframe: TimeframeId; label: string; color: string; timestamp: number; price: number };
        baseLabel: string;
        offset: number;
        rightOffset: number;
      }> = [];
      const clearPeriodTargets = () => {
        chart.removeOverlay({ groupId: PERIOD_TARGETS_GROUP });
        periodTargetSummaryId = null;
      };
      const formatTargetLabel = (entry: (typeof activeTargetOverlays)[number], now: number) => {
        const delta = currentTargetPrice === null ? '—' : currentTargetPrice - entry.target.price;
        const roundedDelta = typeof delta === 'number' ? Number(delta.toFixed(targetPricePrecision)) : null;
        const deltaText = roundedDelta === null ? delta : `${roundedDelta >= 0 ? '+' : ''}${roundedDelta.toLocaleString(undefined, { maximumFractionDigits: targetPricePrecision })}`;
        const periodMs = getTimeframe(entry.target.timeframe)!.ms;
        const secondsLeft = Math.max(0, Math.ceil((entry.target.timestamp + periodMs - now) / 1000));
        const countdown = `${Math.floor(secondsLeft / 60).toString().padStart(2, '0')}:${(secondsLeft % 60).toString().padStart(2, '0')}`;
        return {
          labelPrefix: entry.baseLabel,
          labelDelta: String(deltaText),
          labelCountdown: countdown,
          deltaColor: roundedDelta === null ? '#ffffff' : roundedDelta >= 0 ? '#dc3c4a' : '#50a68d',
        };
      };
      const formatPrice = (price: number) => price.toLocaleString(undefined, { minimumFractionDigits: targetPricePrecision, maximumFractionDigits: targetPricePrecision });
      const formatDelta = (price: number) => {
        if (currentTargetPrice === null) return '—';
        const delta = Number((currentTargetPrice - price).toFixed(targetPricePrecision));
        return `${delta >= 0 ? '+' : ''}${delta.toLocaleString(undefined, { maximumFractionDigits: targetPricePrecision })}`;
      };
      let dailyTarget: { timestamp: number; price: number } | null = null;
      const formatTargetSummary = (entry: (typeof activeTargetOverlays)[number], now: number) => {
        const delta = currentTargetPrice === null ? null : currentTargetPrice - entry.target.price;
        const roundedDelta = delta === null ? null : Number(delta.toFixed(targetPricePrecision));
        const deltaText = roundedDelta === null ? '—' : `${roundedDelta >= 0 ? '+' : ''}${roundedDelta.toLocaleString(undefined, { maximumFractionDigits: targetPricePrecision })}`;
        const periodMs = getTimeframe(entry.target.timeframe)!.ms;
        const endTime = new Date(entry.target.timestamp + periodMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
        const secondsLeft = Math.max(0, Math.ceil((entry.target.timestamp + periodMs - now) / 1000));
        const countdown = `${Math.floor(secondsLeft / 60).toString().padStart(2, '0')}:${(secondsLeft % 60).toString().padStart(2, '0')}`;
        return { prefix: `${entry.target.label}:  ${endTime}  ${formatPrice(entry.target.price)}`, deltaText, trailing: `  ${countdown}`, delta: roundedDelta };
      };
      const refreshTargetLabels = () => {
        const now = Date.now();
        for (const entry of activeTargetOverlays) {
          chart.overrideOverlay({
            id: entry.id,
            extendData: {
              ...formatTargetLabel(entry, now),
              color: entry.target.color,
              labelOffset: entry.offset,
              labelRightOffset: entry.rightOffset,
            },
          });
        }
        if (activeTargetOverlays.length === 0 || currentTargetPrice === null || currentTargetTimestamp === null) return;
        const summaryLines = [
          { label: `当前报价:  ${formatPrice(currentTargetPrice)}`, color: '#111111' },
          ...activeTargetOverlays.map((entry) => {
            const summary = formatTargetSummary(entry, now);
          return { label: summary.prefix, delta: summary.deltaText, trailing: summary.trailing, color: entry.target.color, valueColor: summary.delta === null || summary.delta >= 0 ? '#22ab94' : '#f23645' };
          }),
        ];
        if (dailyTarget) {
          const dayDuration = getTimeframe('1D')!.ms;
          const dayEndTimestamp = dailyTarget.timestamp + dayDuration;
          const dayEnd = new Date(dayEndTimestamp).toLocaleString([], {
            timeZone: 'Asia/Shanghai',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          });
          const secondsLeft = Math.max(0, Math.ceil((dailyTarget.timestamp + dayDuration - now) / 1000));
          const hours = Math.floor(secondsLeft / 3600);
          const minutes = Math.floor((secondsLeft % 3600) / 60);
          const seconds = secondsLeft % 60;
          const countdown = `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
          const delta = currentTargetPrice - dailyTarget.price;
          summaryLines.push({
            label: `1D:  ${dayEnd} ${formatPrice(dailyTarget.price)}`,
            delta: formatDelta(dailyTarget.price),
            trailing: ` ${countdown}`,
            color: '#8b5cf6',
            valueColor: delta >= 0 ? '#22ab94' : '#f23645',
          });
        }
        const overlay = {
          points: [{ timestamp: currentTargetTimestamp, value: currentTargetPrice }],
          extendData: {
            lines: summaryLines,
          },
        };
        if (periodTargetSummaryId) chart.overrideOverlay({ id: periodTargetSummaryId, ...overlay });
        else {
          const id = chart.createOverlay({
            name: 'periodTargetSummary',
            groupId: PERIOD_TARGETS_GROUP,
            ...overlay,
            lock: true,
            zLevel: 100,
            fixedZLevel: true,
          });
          if (typeof id === 'string') periodTargetSummaryId = id;
        }
      };
      const updateTargetLabels = (candle: Candle) => {
        if (!Number.isFinite(candle.close) || !Number.isFinite(candle.time)) return;
        currentTargetPrice = candle.close;
        currentTargetTimestamp = candle.time;
        refreshTargetLabels();
      };
      updatePeriodTargetChanges = updateTargetLabels;
      const refreshPeriodTargets = async (force = false) => {
        const info = main.info();
        const source = getSource(info.source);
        const available = !source.local && PERIOD_TARGETS.every((target) => source.timeframes.includes(target.timeframe));
        if (!periodTargetsEnabled || !available || replay?.active) {
          reserveTargetSpace(false);
          clearPeriodTargets();
          activeTargetOverlays = [];
          periodTargetsKey = '';
          return;
        }
        reserveTargetSpace(true);
        const now = Date.now();
        const dayMs = getTimeframe('1D')!.ms;
        const dailyOffsetMs = info.source === 'binance' ? BINANCE_DAILY_OFFSET_MS : 0;
        const dailyTimestamp = Math.floor((now + dailyOffsetMs) / dayMs) * dayMs - dailyOffsetMs;
        const key = [...PERIOD_TARGETS.map(({ timeframe }) => {
          const ms = getTimeframe(timeframe)!.ms;
          return Math.floor(now / ms) * ms;
        }), ...(source.timeframes.includes('1D') ? [dailyTimestamp] : [])].join(':');
        if ((!force && key === periodTargetsKey) || periodTargetsRefreshInFlight) return;
        if (force) periodTargetsKey = '';
        periodTargetsRefreshInFlight = true;
        const generation = ++periodTargetsGeneration;
        const targets = await Promise.all(
            PERIOD_TARGETS.map(async (target) => {
            const ms = getTimeframe(target.timeframe)!.ms;
            const timestamp = Math.floor(now / ms) * ms;
            try {
              const candles = await source.fetchCandles(info.symbol, target.timeframe, { before: timestamp + ms, limit: 3 });
              const candle = candles.find((item) => Math.floor(item.time / ms) * ms === timestamp);
              return candle ? { ...target, timestamp, price: candle.open } : null;
            } catch {
              return null;
            }
          }),
        );
        let refreshedDailyTarget: typeof dailyTarget = null;
        if (source.timeframes.includes('1D')) {
          try {
            const candles = await source.fetchCandles(info.symbol, '1D', {
              before: dailyTimestamp + dayMs,
              limit: 3,
              ...(info.source === 'binance' ? { timeZone: BINANCE_DAILY_TIMEZONE } : {}),
            });
            const candle = candles.find((item) => Math.floor((item.time + dailyOffsetMs) / dayMs) * dayMs - dailyOffsetMs === dailyTimestamp);
            refreshedDailyTarget = candle ? { timestamp: dailyTimestamp, price: candle.open } : null;
          } catch {
            refreshedDailyTarget = null;
          }
        }
        periodTargetsRefreshInFlight = false;
        const current = main.info();
        if (generation !== periodTargetsGeneration || !periodTargetsEnabled || current.source !== info.source || current.symbol !== info.symbol) return;
        // Providers can publish the first candle of a new interval just after its boundary.
        // Keep the previous drawing and poll this bucket until all current candles are available.
        if (!targets.every((target) => target !== null) || (source.timeframes.includes('1D') && !refreshedDailyTarget)) return;
        dailyTarget = refreshedDailyTarget;
        periodTargetsKey = key;
        const latestBar = chart.getDataList().at(-1);
        currentTargetPrice ??= latestBar?.close ?? null;
        currentTargetTimestamp ??= latestBar?.timestamp ?? null;
        clearPeriodTargets();
        const precision = targetPricePrecision;
        const visibleTargets = targets.filter((target) => target !== null).map((target) => {
          const endTime = target.timestamp + getTimeframe(target.timeframe)!.ms;
          const time = new Date(endTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
          return {
            ...target,
            baseLabel: `${target.label} · ${time} · ${target.price.toFixed(precision)}`,
          };
        });
        const converted = chart.convertToPixel(visibleTargets.map((target) => ({ timestamp: target.timestamp, value: target.price })));
        const pixels = Array.isArray(converted) ? converted : [converted];
        const placed = visibleTargets.map((target, i) => ({ ...target, y: pixels[i]?.y }));
        const sorted = [...placed].sort((a, b) => (a.y ?? 0) - (b.y ?? 0));
        const groups: typeof sorted[] = [];
        for (const target of sorted) {
          const group = groups[groups.length - 1];
          const previous = group?.[group.length - 1];
          if (group && target.y !== undefined && previous?.y !== undefined && target.y - previous.y < 24) group.push(target);
          else groups.push([target]);
        }
        const labelPositions = new Map<string, { offset: number; rightOffset: number }>();
        for (const group of groups) {
          if (group.length === 1) {
            labelPositions.set(group[0].timeframe, { offset: 8, rightOffset: 0 });
            continue;
          }
          const centerY = group.reduce((sum, item) => sum + (item.y ?? 0), 0) / group.length;
          const horizontal = [...group].sort((a, b) => PERIOD_TARGETS.findIndex((item) => item.timeframe === a.timeframe) - PERIOD_TARGETS.findIndex((item) => item.timeframe === b.timeframe));
          const widths = horizontal.map((item) => {
            const parts = formatTargetLabel({ id: '', target: item, baseLabel: item.baseLabel, offset: 0, rightOffset: 0 }, Date.now());
            return (parts.labelPrefix.length + parts.labelDelta.length + parts.labelCountdown.length) * 6.5 + 12;
          });
          horizontal.forEach((item, index) => {
            const after = widths.slice(index + 1).reduce((sum, width) => sum + width, 0);
            labelPositions.set(item.timeframe, {
              offset: (item.y ?? centerY) - centerY + 8,
              rightOffset: after,
            });
          });
        }
        activeTargetOverlays = [];
        for (const target of placed) {
          const position = labelPositions.get(target.timeframe) ?? { offset: 8, rightOffset: 0 };
          const entry = { id: '', target, baseLabel: target.baseLabel, ...position };
          const id = chart.createOverlay({
            name: 'periodTargetRay',
            groupId: PERIOD_TARGETS_GROUP,
            points: [{ timestamp: target.timestamp, value: target.price }],
            extendData: {
              ...formatTargetLabel(entry, Date.now()),
              color: target.color,
              labelOffset: position.offset,
              labelRightOffset: position.rightOffset,
            },
            lock: true,
          });
          if (typeof id === 'string') activeTargetOverlays.push({ ...entry, id });
        }
        refreshTargetLabels();
      };
      const periodTargetsBtn = h(
        'button',
        {
          class: 'tb-btn',
          title: `Period target levels: ${periodTargetsEnabled ? 'on' : 'off'}`,
          'aria-label': 'Period target levels',
          'aria-pressed': String(periodTargetsEnabled),
          onclick: () => {
            periodTargetsEnabled = !periodTargetsEnabled;
            periodTargetsGeneration++;
            deps.storage.setItem(PERIOD_TARGETS_KEY, String(periodTargetsEnabled));
            periodTargetsBtn.classList.toggle('active', periodTargetsEnabled);
            periodTargetsBtn.setAttribute('aria-pressed', String(periodTargetsEnabled));
            periodTargetsBtn.title = `Period target levels: ${periodTargetsEnabled ? 'on' : 'off'}`;
            if (periodTargetsEnabled) void refreshPeriodTargets(true);
            else {
              clearPeriodTargets();
              activeTargetOverlays = [];
            }
          },
        },
        h('span', { html: TARGETS_ICON }),
        h('span', { class: 'tb-label' }, 'Targets'),
      );
      periodTargetsBtn.classList.toggle('active', periodTargetsEnabled);
      switching.onContext(() => {
        periodTargetsGeneration++;
        clearPeriodTargets();
        activeTargetOverlays = [];
        currentTargetPrice = null;
        currentTargetTimestamp = null;
        periodTargetsKey = '';
        void refreshPeriodTargets(true);
      });
      replay.onChange(() => void refreshPeriodTargets(true));
      window.setInterval(() => {
        void refreshPeriodTargets();
        refreshTargetLabels();
      }, 1000);
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) void refreshPeriodTargets();
      });
      void refreshPeriodTargets(true);
      const layout = new LayoutManager({
        main,
        mainWrap: wrap,
        storage: deps.storage,
        theme,
        styles: deps.styles,
        toast: (m, k) => app.toast(m, k),
        onLiveCandle: (pane, candle) => onPaneCandle(pane, candle),
      });

      const watchlist = createWatchlist({
        storage: deps.storage,
        focusedPane: () => layout.focused(),
        metaFor: (source, symbol) => layout.metaFor(source, symbol),
        toast: (m, k) => app.toast(m, k),
      });
      onWatchPrice = (pane, candle) => {
        const info = pane.info();
        watchlist.controller.onChartPrice(info.source, info.symbol, candle.close, Date.now());
      };
      layout.onChange(() => watchlist.panel.refresh());
      switching.onContext(() => watchlist.panel.refresh());
      deps.root.querySelector('.workspace')?.append(watchlist.panel.root);
      deps.root.querySelector('.drawbar')?.append(watchlist.panel.drawbarButton);

      // ---------------------------------------------------------------- share links
      /** What a link is made from: the main chart as it is now and the layout. */
      const snapshot = (): ChartSnapshot => {
        const state = api().getState();
        return {
          source: state.source,
          symbol: state.symbol,
          timeframe: state.timeframe,
          style: app.chartStyle(),
          range: readRange(chart),
          indicators: api().listIndicators().map((i) => ({ name: i.name, params: [...i.params] })),
          compare: app.compareReport().map((c) => ({ source: c.source, symbol: c.symbol })),
          drawings: state.drawings,
          scripts: state.scripts ?? [],
          layout: layout.currentConfig(),
        };
      };
      const share = createShareControl({
        snapshot,
        toast: (m, k) => app.toast(m, k),
        // A button in the More menu has no box of its own; open under the menu button instead.
        fallbackAnchor: () => deps.root.querySelector<HTMLElement>('.topbar .tb-more:not([hidden])') ?? deps.root.querySelector<HTMLElement>('.topbar'),
      });
      document.addEventListener('keydown', (e) => {
        if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyK' && !topModal() && !isTypingTarget(e.target)) {
          e.preventDefault();
          share.toggle();
        }
      });

      const env: HostEnv = {
        pane: (index) => layout.pane(index) as PaneLike | null,
        sources: () => SOURCES.map((s) => s.id),
        symbols: (source) => loadSymbols(getSource(source), deps.storage),
        searchSymbols: async (source, query) => (await getSource(source).search?.(query)) ?? [],
        fetchCandles: (source, symbol, timeframe, options) => getSource(source).fetchCandles(symbol, timeframe, options),
        draw: (overlay, points, text) => {
          const id = api().draw(overlay, points, text);
          return typeof id === 'string' ? id : null;
        },
        removeDrawing: (id) => {
          const exists = chart.getOverlays({ id, groupId: DRAWINGS_GROUP }).length > 0;
          if (exists) chart.removeOverlay({ id });
          return exists;
        },
        clearDrawings: () => {
          const count = chart.getOverlays({ groupId: DRAWINGS_GROUP }).length;
          if (count) chart.removeOverlay({ groupId: DRAWINGS_GROUP });
          return count;
        },
        scriptRunner: () => {
          const run = api().runScript;
          return typeof run === 'function' ? run : undefined;
        },
        backtestReader: () => {
          const read = api().getBacktest;
          return typeof read === 'function' ? read : undefined;
        },
        background: () => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#0f1115',
        paint: () =>
          new Promise<boolean>((resolve) => {
            // In a hidden tab frames come from the timer fallback below, which browsers slow to about 1 per second.
            const timer = setTimeout(() => resolve(false), document.hidden ? 4000 : 800);
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                clearTimeout(timer);
                resolve(true);
              }),
            );
          }),
        alerts: engine,
        requestNotifications: () => void ensureNotificationPermission(),
        replay,
        layout,
        watchlist: watchlist.controller,
        compare: {
          report: () => app.compareReport(),
          add: (item) => app.addCompare(item),
          remove: (item) => app.removeCompare(item),
          clear: () => app.clearCompare(),
        },
        share: (include) => makeShareLink(snapshot(), include),
        embed: (include) => makeEmbedLink(snapshot(), include),
      };
      const handlers = createHandlers(env);

      // ---------------------------------------------------------------- top bar
      const alertsPanel = createAlertsPanel({
        engine,
        chart: () => chart,
        symbol: () => main.info(),
        indicators: () => main.indicators(),
        create: (params) =>
          dispatch(handlers, 'set_alert', params).then((r) => {
            if (!r.ok) throw new Error(r.error);
            return r.result;
          }),
        toast: (m, k) => app.toast(m, k),
      });
      const replayBtn = h(
        'button',
        {
          class: 'tb-btn',
          title: 'Bar replay: pick a start bar, then play forward',
          onclick: () => replay!.pick(),
        },
        h('span', { html: REPLAY_ICON }),
        h('span', { class: 'tb-label' }, 'Replay'),
      );
      replay.onChange(() => replayBtn.classList.toggle('active', replay!.active || replay!.state().picking));
      const agentPanel = createAgentPanel({ storage: deps.storage, onChange: (s) => applyBridge(s) });

      const layoutControl = layout.createControl();
      const topbar = deps.root.querySelector('.topbar');
      const spacer = topbar?.querySelector('.spacer');
      if (topbar && spacer) {
        spacer.before(h('div', { class: 'feature-group' }, alertsPanel.button, replayBtn, periodTargetsBtn, layoutControl.el, watchlist.panel.button));
        (topbar.querySelector('.status') ?? spacer).after(agentPanel.button);
        (topbar.querySelector('[data-action="image"]') ?? spacer).before(share.el);
        deps.topbar.add(
          { id: 'share', el: share.button, run: (anchor) => share.toggle(anchor) },
          { id: 'alerts', el: alertsPanel.button },
          { id: 'replay', el: replayBtn },
          { id: 'periodTargets', el: periodTargetsBtn },
          { id: 'layout', el: layoutControl.button, run: (anchor) => layoutControl.open(anchor) },
          { id: 'watchlist', el: watchlist.panel.button },
          { id: 'agent', el: agentPanel.button },
        );
      }

      // ---------------------------------------------------------------- agent bridge
      let client: BridgeClient | null = null;
      const applyBridge = (settings: ReturnType<typeof agentPanel.settings>) => {
        client?.stop();
        client = null;
        paintWhileHidden = settings.enabled && Boolean(settings.token);
        moveFramesToTimers();
        if (!settings.enabled || !settings.token) {
          agentPanel.setStatus('off');
          return;
        }
        client = new BridgeClient({
          url: `ws://127.0.0.1:${settings.port}`,
          token: settings.token,
          app: APP.id,
          version: APP.version,
          handle: (method, params) => dispatch(handlers, method, params),
          onStatus: (status, detail) => agentPanel.setStatus(status, detail),
          onActivity: (method, ok, error) => agentPanel.logActivity(method, ok, error),
        });
        client.start();
      };
      applyBridge(agentPanel.settings());

      // ---------------------------------------------------------------- automation handle
      Object.assign(api(), {
        alerts: {
          list: () => engine.list(),
          add: (params: Record<string, unknown>) => dispatch(handlers, 'set_alert', params),
          remove: (id: string) => engine.remove(id),
          /** Feeds a synthetic update to the main chart's alerts, for testing delivery. */
          simulate: (price: number) => {
            const bars = chart.getDataList();
            const last = bars[bars.length - 1];
            if (!last) return [];
            const candle: Candle = { time: last.timestamp, open: last.open, high: Math.max(last.high, price), low: Math.min(last.low, price), close: price, volume: last.volume ?? 0 };
            const info = main.info();
            const fired = engine.onTick(info.source, info.symbol, { time: candle.time, price, high: candle.high, low: candle.low }, tickContext(main));
            fire(fired);
            return fired.map((f) => f.alert.id);
          },
        },
        replay: {
          start: (opts: Record<string, unknown>) => dispatch(handlers, 'start_replay', opts),
          step: (bars = 1) => dispatch(handlers, 'step_replay', { bars }),
          stop: () => dispatch(handlers, 'stop_replay', {}),
          state: () => replay!.state(),
        },
        watchlist: {
          list: () => watchlist.controller.report(),
          add: (params: Record<string, unknown>) => dispatch(handlers, 'add_to_watchlist', params),
          remove: (params: Record<string, unknown>) => dispatch(handlers, 'remove_from_watchlist', params),
          /** Shows or hides the panel; no argument toggles it. */
          toggle: (open?: boolean) => watchlist.controller.setOpen(open ?? !watchlist.controller.open),
        },
        layout: {
          set: (params: Record<string, unknown>) => dispatch(handlers, 'set_layout', params),
          state: () => layout.state(),
        },
        /**
         * A link that opens this chart; include picks what it carries (see src/share/codec.ts).
         * With embed: true it is the URL for an iframe instead, with an optional theme.
         */
        share: async (options: { include?: unknown; embed?: unknown; theme?: unknown } = {}) => {
          const include = parseInclude(options?.include);
          if (options?.embed !== undefined && typeof options.embed !== 'boolean') throw new Error('embed must be true or false');
          if (!options?.embed) return (await makeShareLink(snapshot(), include)).url;
          return (await makeEmbedLink(snapshot(), include, parseEmbedOptions({ theme: options.theme }))).url;
        },
        /** The iframe HTML that embeds this chart in another page; theme, width and height are optional. */
        embedCode: async (options: { include?: unknown; theme?: unknown; width?: unknown; height?: unknown } = {}) =>
          (await makeEmbedLink(snapshot(), parseInclude(options?.include), parseEmbedOptions(options))).html,
        bridge: {
          status: () => client?.status ?? 'off',
          call: (method: string, params: Record<string, unknown> = {}) => dispatch(handlers, method as never, params),
        },
      });

      void layout.init();
      if (deps.shared) showShared(deps.shared);
    },
  };
}
