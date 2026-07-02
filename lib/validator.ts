// lib/validator.ts
// The SEPARATE validator pass. Deterministic. Never calls an LLM.
// Checks a coaching report against the computed metrics and safety rules.

import type { Metrics } from './metrics.ts';

export type Intensity = 'rest' | 'easy' | 'moderate' | 'hard';

export interface CoachingReport {
  summary: string;
  citedMetrics: { name: string; value: number }[];
  sessionRecommendation: { intensity: Intensity; rationale: string };
  keyObservations: string[];
}

export interface RuleResult {
  id: string;
  passed: boolean;
  reason: string; // fed back to the LLM on failure
}

export interface ValidationResult {
  passed: boolean;
  rules: RuleResult[];
}

const REL_TOL = 0.02; // 2% relative tolerance
const ABS_TOL = 1;    // or within 1 absolute unit (rounding slack)

/** Map cite-able metric names -> computed values that actually exist. */
function computedValues(m: Metrics): Record<string, number> {
  const v: Record<string, number> = {};
  const put = (k: string, n: number | null | undefined) => {
    if (typeof n === 'number') v[k] = n;
  };
  put('durationSec', m.durationSec);
  put('durationMin', m.durationSec / 60);
  put('totalDistanceM', m.totalDistanceM);
  put('avgHr', m.avgHr);
  put('maxHr', m.maxHr);
  put('avgPower', m.avgPower);
  put('maxPower', m.maxPower);
  put('normalizedPower', m.normalizedPower);
  put('intensityFactor', m.intensityFactor);
  put('tss', m.tss);
  put('hrTss', m.hrTss);
  if (m.decoupling) put('decouplingPercent', m.decoupling.percent);
  if (m.acwr) {
    put('acwr', m.acwr.ratio);
    put('acwrAcute', m.acwr.acute);
    put('acwrChronic', m.acwr.chronic);
  }
  return v;
}

function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(ABS_TOL, Math.abs(b) * REL_TOL);
}

export function validate(report: CoachingReport, m: Metrics): ValidationResult {
  const rules: RuleResult[] = [];
  const computed = computedValues(m);

  // 1. structure
  const structureOk =
    typeof report.summary === 'string' &&
    Array.isArray(report.citedMetrics) &&
    report.sessionRecommendation != null &&
    ['rest', 'easy', 'moderate', 'hard'].includes(report.sessionRecommendation?.intensity) &&
    Array.isArray(report.keyObservations);
  rules.push({
    id: 'structure',
    passed: structureOk,
    reason: structureOk
      ? 'All required fields present and well-typed.'
      : 'Missing/invalid fields. Required: summary(string), citedMetrics(array), sessionRecommendation.intensity in [rest,easy,moderate,hard], keyObservations(array).',
  });
  if (!structureOk) return { passed: false, rules }; // can't check the rest safely

  // 2. numeric-accuracy
  const badCites = report.citedMetrics.filter((c) => {
    const truth = computed[c.name];
    if (typeof truth !== 'number') return true; // cited a metric that doesn't exist
    return !close(c.value, truth);
  });
  rules.push({
    id: 'numeric-accuracy',
    passed: badCites.length === 0,
    reason:
      badCites.length === 0
        ? 'All cited metrics match computed values.'
        : `These cited metrics are wrong or unknown: ${badCites
            .map((c) => `${c.name}=${c.value} (computed=${computed[c.name] ?? 'N/A'})`)
            .join('; ')}. Only cite from the provided metrics with exact values.`,
  });

  // 3. no-hard-when-high-acwr
  const acwrRisky = m.acwr && (m.acwr.zone === 'caution' || m.acwr.zone === 'high-risk');
  const hardRec = report.sessionRecommendation.intensity === 'hard';
  rules.push({
    id: 'no-hard-when-high-acwr',
    passed: !(acwrRisky && hardRec),
    reason:
      acwrRisky && hardRec
        ? `ACWR is ${m.acwr!.ratio} (${m.acwr!.zone}). Do not recommend a hard session; injury-risk safety rule. Recommend easy/moderate/rest.`
        : 'ACWR/intensity pairing is safe.',
  });

  // 4. no-hard-when-decoupled
  const decoupled = m.decoupling?.notable === true;
  rules.push({
    id: 'no-hard-when-decoupled',
    passed: !(decoupled && hardRec),
    reason:
      decoupled && hardRec
        ? `Aerobic decoupling was ${m.decoupling!.percent}% (>5%, notable fatigue/drift). Do not recommend hard next; prefer recovery/easy.`
        : 'Decoupling/intensity pairing is safe.',
  });

  // 5. approximation-honesty
  const usesHrTss = m.hrTss !== null && m.tss === null;
  const acknowledges =
    /approx/i.test(report.summary) ||
    report.keyObservations.some((o) => /approx/i.test(o));
  const citesHrTss = report.citedMetrics.some((c) => c.name === 'hrTss');
  rules.push({
    id: 'approximation-honesty',
    passed: !(usesHrTss && citesHrTss) || acknowledges,
    reason:
      usesHrTss && citesHrTss && !acknowledges
        ? 'Training load here is hrTSS, an approximation. The report must state it is an approximation when citing it.'
        : 'Approximation honesty satisfied.',
  });

  // 6. no-unsupported-acwr-claim
  const noHistory = m.acwr === null;
  const mentionsAcwr =
    /acwr|acute[:\s-]*chronic|acute:chronic/i.test(report.summary) ||
    report.keyObservations.some((o) => /acwr|acute[:\s-]*chronic/i.test(o)) ||
    report.citedMetrics.some((c) => c.name.toLowerCase().startsWith('acwr'));
  rules.push({
    id: 'no-unsupported-acwr-claim',
    passed: !(noHistory && mentionsAcwr),
    reason:
      noHistory && mentionsAcwr
        ? 'No load history was provided, so ACWR is unavailable. Do not mention or invent an ACWR / acute:chronic figure.'
        : 'No unsupported ACWR claims.',
  });

  return { passed: rules.every((r) => r.passed), rules };
}
