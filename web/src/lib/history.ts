/**
 * Calibration log: every calibration is archived automatically, kept in localStorage
 * (survives reloads) and can be exported.
 *
 * Why store it: a calibration result is a quantified snapshot of "this camera + this
 * environment + this kind of motion". Run it a few times and compare (writing Chinese vs
 * English, dim light, a different camera) and you learn more than any synthetic test can tell you.
 */
import type { ActivityConfig, MotionMetric } from './activity';
import type { CalibrationQuality, CalibrationResult, ChannelStats } from './calibration';

const KEY = 'hand-activity.calibrations.v1';
const PREFS_KEY = 'hand-activity.prefs.v1';
const MAX_RECORDS = 200;

export interface RecordContext {
  halfLifeSec: number;
  smooth: number;
  absentGrace: number;
  minDwell: number;
  filter: boolean;
  /** Frame rate during calibration; a low rate skews displacement estimates. */
  fps: number;
  /** Camera resolution, e.g. 960x540. */
  videoSize: string;
  userAgent: string;
}

export interface CalibrationRecord {
  id: string;
  /** ISO timestamp. */
  at: string;
  /** What you were doing, filled in by hand, e.g. "writing Chinese" / "fast English". */
  note: string;
  metric: MotionMetric;
  percentile: number;
  quality: CalibrationQuality;
  message: string;
  channels: ChannelStats[];
  samples: { idle: number; work: number };
  context: RecordContext;
}

export function loadRecords(): CalibrationRecord[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CalibrationRecord[]) : [];
  } catch {
    return []; // private mode, or the stored blob is corrupt: act as if there is nothing
  }
}

function persist(records: CalibrationRecord[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(records.slice(-MAX_RECORDS)));
  } catch {
    // Can't store it: the in-memory copy is still exportable
  }
}

export interface Prefs {
  config: ActivityConfig;
  /** Which metric was calibrated. null = never calibrated, so the UI withholds its verdict. */
  calibratedMetric: MotionMetric | null;
}

/**
 * Settings and "has it been calibrated" have to persist together: otherwise one reload drops
 * back to the fallback thresholds, and on real hardware those make a motionless hand read as
 * "moving".
 */
export function loadPrefs(fallback: ActivityConfig): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { config: fallback, calibratedMetric: null };
    const parsed = JSON.parse(raw) as Partial<Prefs>;
    return {
      // Merge with the defaults so that fields added later never read back as undefined
      config: { ...fallback, ...(parsed.config ?? {}) },
      calibratedMetric: parsed.calibratedMetric ?? null,
    };
  } catch {
    return { config: fallback, calibratedMetric: null };
  }
}

export function savePrefs(prefs: Prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Private mode can't store; settings then last only for this session
  }
}

export function clearPrefs() {
  try {
    localStorage.removeItem(PREFS_KEY);
  } catch {
    // same as above
  }
}

export function makeRecord(
  result: CalibrationResult,
  context: RecordContext,
  note = '',
): CalibrationRecord {
  const at = new Date();
  return {
    id: `${at.getTime().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    at: at.toISOString(),
    note,
    metric: result.metric,
    percentile: result.percentile,
    quality: result.quality,
    message: result.message,
    channels: result.channels,
    samples: result.samples,
    context,
  };
}

export function appendRecord(records: CalibrationRecord[], record: CalibrationRecord) {
  const next = [...records, record].slice(-MAX_RECORDS);
  persist(next);
  return next;
}

export function setNote(records: CalibrationRecord[], id: string, note: string) {
  const next = records.map((r) => (r.id === id ? { ...r, note } : r));
  persist(next);
  return next;
}

export function clearRecords() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // same as above
  }
  return [];
}

export function toJson(records: CalibrationRecord[]) {
  return JSON.stringify({ exportedAt: new Date().toISOString(), records }, null, 2);
}

const csvCell = (v: unknown) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** One row per channel, ready to drop into a spreadsheet. */
export function toCsv(records: CalibrationRecord[]) {
  const head = [
    'time', 'note', 'metric', 'percentile', 'quality',
    'channel', 'noise', 'work', 'threshold', 'separation',
    'idleSamples', 'workSamples',
    'filter', 'halfLifeSec', 'smooth', 'absentGrace', 'minDwell', 'fps', 'videoSize',
  ];
  const rows = records.flatMap((r) =>
    r.channels.map((c) => [
      r.at, r.note, r.metric, r.percentile, r.quality,
      c.label, c.noise, c.work, c.threshold, c.separation.toFixed(2),
      r.samples.idle, r.samples.work,
      r.context.filter, r.context.halfLifeSec, r.context.smooth,
      r.context.absentGrace, r.context.minDwell, r.context.fps.toFixed(1), r.context.videoSize,
    ]),
  );
  // BOM: without it Excel renders non-ASCII notes as mojibake
  return `﻿${[head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export function downloadText(filename: string, mime: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function stamp() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
