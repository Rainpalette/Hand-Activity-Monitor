import { beforeEach, describe, expect, it } from 'vitest';
import {
  appendRecord,
  clearPrefs,
  clearRecords,
  loadPrefs,
  loadRecords,
  makeRecord,
  savePrefs,
  setNote,
  toCsv,
  toJson,
} from './history';
import type { RecordContext } from './history';
import { defaultConfig } from './activity';
import type { CalibrationResult } from './calibration';

/** The node environment has no localStorage; drop in an in-memory one. */
class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
}

const result = (quality: CalibrationResult['quality'] = 'good'): CalibrationResult => ({
  metric: 'decomposed',
  percentile: 0.75,
  quality,
  message: 'Hand travel 0.16 -> 0.67 (4.2x)',
  channels: [
    { name: 'translation', label: 'Hand travel', noise: 0.16, noiseHigh: 0.19, work: 0.67, threshold: 0.36, separation: 4.19 },
    { name: 'articulation', label: 'Finger motion', noise: 0.33, noiseHigh: 0.4, work: 1.82, threshold: 0.93, separation: 5.52 },
  ],
  samples: { idle: 71, work: 74 },
});

const context: RecordContext = {
  halfLifeSec: 1,
  smooth: 0.75,
  absentGrace: 0.3,
  minDwell: 0.5,
  filter: true,
  fps: 16,
  videoSize: '960x540',
  userAgent: 'test',
};

beforeEach(() => {
  (globalThis as { localStorage?: Storage }).localStorage = new MemoryStorage() as unknown as Storage;
});

describe('calibration records', () => {
  it('round-trips through localStorage unchanged', () => {
    const records = appendRecord([], makeRecord(result(), context, 'fast English'));
    const reloaded = loadRecords();
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0]!.note).toBe('fast English');
    expect(reloaded[0]!.channels[0]!.threshold).toBe(0.36);
    expect(reloaded[0]!.context.fps).toBe(16);
    expect(records[0]!.id).toBe(reloaded[0]!.id);
  });

  it('stores failed calibrations too — "this environment cannot separate" is data', () => {
    appendRecord([], makeRecord(result('bad'), context));
    expect(loadRecords()[0]!.quality).toBe('bad');
  });

  it('writes the note to the record you name, and persists it', () => {
    let records = appendRecord([], makeRecord(result(), context));
    records = appendRecord(records, makeRecord(result(), context));
    records = setNote(records, records[1]!.id, 'writing Chinese');
    expect(loadRecords()[1]!.note).toBe('writing Chinese');
    expect(loadRecords()[0]!.note).toBe('');
  });

  it('reads back an empty array after clearing instead of throwing', () => {
    appendRecord([], makeRecord(result(), context));
    expect(clearRecords()).toEqual([]);
    expect(loadRecords()).toEqual([]);
  });

  it('survives a corrupt payload by returning nothing', () => {
    localStorage.setItem('hand-activity.calibrations.v1', '{not json');
    expect(loadRecords()).toEqual([]);
  });
});

describe('export', () => {
  it('CSV has one row per channel, a BOM, and escapes commas', () => {
    const records = appendRecord([], makeRecord(result(), context, 'fast English, with comma'));
    const csv = toCsv(records);

    expect(csv.charCodeAt(0)).toBe(0xfeff); // without a BOM Excel mangles non-ASCII notes
    const lines = csv.replace('﻿', '').trim().split('\r\n');
    expect(lines).toHaveLength(3); // header + two channels
    expect(lines[0]!.split(',')).toHaveLength(19);
    expect(csv).toContain('"fast English, with comma"');
    expect(lines[1]).toContain('Hand travel');
  });

  it('JSON carries the export time and the full nested structure', () => {
    const records = appendRecord([], makeRecord(result(), context));
    const parsed = JSON.parse(toJson(records));
    expect(Object.keys(parsed)).toEqual(['exportedAt', 'records']);
    expect(parsed.records[0].channels).toHaveLength(2);
    expect(parsed.records[0].context.videoSize).toBe('960x540');
  });
});

describe('settings persistence', () => {
  it('uses the defaults and reports not-calibrated when nothing is stored', () => {
    const prefs = loadPrefs(defaultConfig);
    expect(prefs.calibratedMetric).toBeNull();
    expect(prefs.config.thrTranslation).toBe(defaultConfig.thrTranslation);
  });

  it('reads back stored thresholds and the calibrated flag', () => {
    savePrefs({
      config: { ...defaultConfig, thrTranslation: 0.36 },
      calibratedMetric: 'decomposed',
    });
    const prefs = loadPrefs(defaultConfig);
    expect(prefs.config.thrTranslation).toBe(0.36);
    expect(prefs.calibratedMetric).toBe('decomposed');
  });

  it('merges with the defaults so later fields never read as undefined', () => {
    localStorage.setItem(
      'hand-activity.prefs.v1',
      JSON.stringify({ config: { thrTranslation: 0.5 }, calibratedMetric: 'decomposed' }),
    );
    const prefs = loadPrefs(defaultConfig);
    expect(prefs.config.thrTranslation).toBe(0.5);
    expect(prefs.config.halfLifeSec).toBe(defaultConfig.halfLifeSec); // from the defaults
  });

  it('returns to the defaults after clearing', () => {
    savePrefs({ config: defaultConfig, calibratedMetric: 'decomposed' });
    clearPrefs();
    expect(loadPrefs(defaultConfig).calibratedMetric).toBeNull();
  });
});
