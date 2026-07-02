// lib/agent.test.ts
// Run: node --experimental-strip-types --test lib/agent.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validate, type CoachingReport } from './validator.ts';
import { runCoachingAgent, type GenerateFn } from './agent.ts';
import type { Metrics } from './metrics.ts';

function baseMetrics(overrides: Partial<Metrics> = {}): Metrics {
  return {
    durationSec: 3600,
    totalDistanceM: 20000,
    avgHr: 150,
    maxHr: 175,
    avgPower: 200,
    maxPower: 400,
    normalizedPower: 210,
    intensityFactor: 0.84,
    tss: 70,
    hrTss: null,
    hrTssIsApproximation: false,
    decoupling: { percent: 2, basis: 'power:hr', notable: false },
    acwr: { acute: 350, chronic: 300, ratio: 1.17, zone: 'optimal' },
    notes: [],
    ...overrides,
  };
}

const goodReport: CoachingReport = {
  summary: 'Solid tempo ride at IF 0.84.',
  citedMetrics: [
    { name: 'tss', value: 70 },
    { name: 'normalizedPower', value: 210 },
  ],
  sessionRecommendation: { intensity: 'moderate', rationale: 'Load is balanced.' },
  keyObservations: ['Low decoupling indicates good aerobic durability.'],
};

test('validator: clean report passes all rules', () => {
  const r = validate(goodReport, baseMetrics());
  assert.equal(r.passed, true);
});

test('validator: hallucinated number fails numeric-accuracy', () => {
  const bad = { ...goodReport, citedMetrics: [{ name: 'tss', value: 999 }] };
  const r = validate(bad, baseMetrics());
  assert.equal(r.passed, false);
  assert.equal(r.rules.find((x) => x.id === 'numeric-accuracy')!.passed, false);
});

test('validator: hard session on high-risk ACWR fails safety rule', () => {
  const m = baseMetrics({ acwr: { acute: 700, chronic: 280, ratio: 2.5, zone: 'high-risk' } });
  const bad: CoachingReport = {
    ...goodReport,
    sessionRecommendation: { intensity: 'hard', rationale: 'Go big.' },
  };
  const r = validate(bad, m);
  assert.equal(r.rules.find((x) => x.id === 'no-hard-when-high-acwr')!.passed, false);
});

test('validator: hard session when decoupled fails', () => {
  const m = baseMetrics({ decoupling: { percent: 9, basis: 'power:hr', notable: true } });
  const bad: CoachingReport = {
    ...goodReport,
    sessionRecommendation: { intensity: 'hard', rationale: 'Feeling fresh.' },
  };
  const r = validate(bad, m);
  assert.equal(r.rules.find((x) => x.id === 'no-hard-when-decoupled')!.passed, false);
});

test('validator: citing hrTss without approximation note fails honesty rule', () => {
  const m = baseMetrics({ tss: null, hrTss: 65, hrTssIsApproximation: true });
  const bad: CoachingReport = {
    ...goodReport,
    summary: 'Good session.',
    citedMetrics: [{ name: 'hrTss', value: 65 }],
    keyObservations: ['Nice work.'],
  };
  const r = validate(bad, m);
  assert.equal(r.rules.find((x) => x.id === 'approximation-honesty')!.passed, false);
});

test('validator: inventing ACWR with no history fails', () => {
  const m = baseMetrics({ acwr: null });
  const bad: CoachingReport = {
    ...goodReport,
    summary: 'Your ACWR looks fine.',
    citedMetrics: [{ name: 'tss', value: 70 }],
  };
  const r = validate(bad, m);
  assert.equal(r.rules.find((x) => x.id === 'no-unsupported-acwr-claim')!.passed, false);
});

test('agent loop: fails once, feeds back, then passes (retries=1)', async () => {
  const m = baseMetrics();
  let call = 0;
  const generate: GenerateFn = async () => {
    call++;
    if (call === 1) {
      // hallucinated TSS -> should fail numeric-accuracy
      return JSON.stringify({ ...goodReport, citedMetrics: [{ name: 'tss', value: 999 }] });
    }
    return JSON.stringify(goodReport);
  };
  const res = await runCoachingAgent(m, generate, 3);
  assert.equal(res.passed, true);
  assert.equal(res.retries, 1);
  assert.equal(res.attempts.length, 2);
  assert.equal(res.attempts[0].validation!.passed, false);
  assert.equal(res.attempts[1].validation!.passed, true);
});

test('agent loop: never passes -> exhausts cap, flagged not passed', async () => {
  const m = baseMetrics();
  const generate: GenerateFn = async () =>
    JSON.stringify({ ...goodReport, citedMetrics: [{ name: 'tss', value: 999 }] });
  const res = await runCoachingAgent(m, generate, 2);
  assert.equal(res.passed, false);
  assert.equal(res.retries, 2);
  assert.equal(res.attempts.length, 3); // 1 initial + 2 retries
});

test('agent loop: recovers from non-JSON output', async () => {
  const m = baseMetrics();
  let call = 0;
  const generate: GenerateFn = async () => {
    call++;
    if (call === 1) return 'Here is your report: (oops, not json)';
    return '```json\n' + JSON.stringify(goodReport) + '\n```';
  };
  const res = await runCoachingAgent(m, generate, 3);
  assert.equal(res.passed, true);
  assert.equal(res.attempts[0].parsedOk, false);
  assert.equal(res.attempts[1].parsedOk, true);
});
