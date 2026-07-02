// lib/metrics.test.ts
// Run: node --experimental-strip-types --test lib/metrics.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeMetrics,
  normalizedPower,
  aerobicDecoupling,
  acwr,
  type FitRecord,
} from './metrics.ts';

const START = new Date('2025-01-01T06:00:00Z').getTime();

/** N records, 1s apart, with a field-builder. Duration = N-1 seconds. */
function build(n: number, fn: (i: number) => Partial<FitRecord>): FitRecord[] {
  return Array.from({ length: n }, (_, i) => ({
    timestamp: new Date(START + i * 1000),
    ...fn(i),
  }));
}

test('normalizedPower: constant power returns that power', () => {
  const recs = build(60, () => ({ power: 200 }));
  assert.equal(normalizedPower(recs), 200);
});

test('normalizedPower: null when fewer than 30 samples', () => {
  const recs = build(10, () => ({ power: 200 }));
  assert.equal(normalizedPower(recs), null);
});

test('TSS: 1 hour at FTP equals exactly 100', () => {
  // 3601 samples, 1s apart => duration 3600s. Constant 200W, FTP 200 => IF 1.0.
  const recs = build(3601, () => ({ power: 200, heartRate: 150 }));
  const m = computeMetrics({ records: recs, ftp: 200 });
  assert.equal(m.normalizedPower, 200);
  assert.equal(m.intensityFactor, 1);
  assert.equal(m.tss, 100);
  assert.equal(m.hrTss, null); // power TSS available => no hr fallback
});

test('IntensityFactor: NP/FTP', () => {
  const recs = build(60, () => ({ power: 200 }));
  const m = computeMetrics({ records: recs, ftp: 250 });
  assert.equal(m.intensityFactor, 0.8);
});

test('power present but no FTP: NP computed, TSS null, note emitted', () => {
  const recs = build(60, () => ({ power: 200 }));
  const m = computeMetrics({ records: recs });
  assert.equal(m.normalizedPower, 200);
  assert.equal(m.tss, null);
  assert.ok(m.notes.some((n) => n.includes('FTP not provided')));
});

test('aerobicDecoupling: power:hr, HR drift produces positive notable %', () => {
  // first half ratio 2.0 (200/100), second half 1.6 (200/125) => 20% decoupling
  const recs = build(8, (i) => ({ power: 200, heartRate: i < 4 ? 100 : 125 }));
  const d = aerobicDecoupling(recs)!;
  assert.equal(d.basis, 'power:hr');
  assert.equal(d.percent, 20);
  assert.equal(d.notable, true);
});

test('aerobicDecoupling: speed:hr fallback when no power', () => {
  const recs = build(8, (i) => ({ speed: 3.0, heartRate: i < 4 ? 150 : 165 }));
  const d = aerobicDecoupling(recs)!;
  assert.equal(d.basis, 'speed:hr');
  assert.ok(d.percent > 8 && d.percent < 10); // ~9.09%
  assert.equal(d.notable, true);
});

test('hrTSS: labeled approximation using avgHR/thresholdHR', () => {
  // 3601 samples => 3600s = 1h. avgHR 135, thresholdHR 150 => IF_hr 0.9 => 0.81*100 = 81
  const recs = build(3601, () => ({ heartRate: 135, speed: 3 }));
  const m = computeMetrics({ records: recs, thresholdHr: 150 });
  assert.equal(m.tss, null);
  assert.equal(m.hrTss, 81);
  assert.equal(m.hrTssIsApproximation, true);
  assert.ok(m.notes.some((n) => n.toLowerCase().includes('approximation')));
});

test('ACWR: balanced history => ratio 1.0, optimal', () => {
  const hist = Array.from({ length: 28 }, (_, i) => ({
    date: new Date(START - i * 86_400_000).toISOString(),
    tss: 50,
  }));
  const a = acwr(hist)!;
  assert.equal(a.acute, 350); // 7 * 50
  assert.equal(a.chronic, 350); // (28*50)/4
  assert.equal(a.ratio, 1);
  assert.equal(a.zone, 'optimal');
});

test('ACWR: spike => high-risk', () => {
  const hist = Array.from({ length: 28 }, (_, i) => ({
    date: new Date(START - i * 86_400_000).toISOString(),
    tss: i < 7 ? 100 : 20,
  }));
  const a = acwr(hist)!;
  assert.equal(a.acute, 700);
  assert.equal(a.chronic, 280); // (700 + 21*20)/4 = 1120/4
  assert.equal(a.ratio, 2.5);
  assert.equal(a.zone, 'high-risk');
});

test('ACWR: skipped honestly when no history', () => {
  const recs = build(60, () => ({ power: 200, heartRate: 150 }));
  const m = computeMetrics({ records: recs, ftp: 200 });
  assert.equal(m.acwr, null);
  assert.ok(m.notes.some((n) => n.includes('ACWR skipped')));
});

test('basics: duration, distance, avg/max HR', () => {
  const recs = build(11, (i) => ({ heartRate: 100 + i, distance: i * 10 }));
  const m = computeMetrics({ records: recs });
  assert.equal(m.durationSec, 10);
  assert.equal(m.totalDistanceM, 100);
  assert.equal(m.avgHr, 105);
  assert.equal(m.maxHr, 110);
});
