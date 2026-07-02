// lib/agent.ts
// The agentic loop. Orchestrates: LLM generates -> validator checks -> on failure,
// feed the specific failed rules back -> regenerate -> until pass or retry cap.
// The LLM call is injected (`generate`) so the loop is testable and provider-agnostic.

import type { Metrics } from './metrics.ts';
import { validate, type CoachingReport, type ValidationResult } from './validator.ts';

export type GenerateFn = (messages: { role: 'user' | 'assistant'; content: string }[]) => Promise<string>;

export interface Attempt {
  n: number;
  raw: string;
  parsedOk: boolean;
  validation: ValidationResult | null;
}

export interface AgentResult {
  report: CoachingReport | null;
  passed: boolean;
  retries: number;          // number of *re*generations after the first attempt
  attempts: Attempt[];
  metrics: Metrics;
}

export function systemPrompt(): string {
  return [
    'You are a cautious endurance-coaching agent.',
    'You are given COMPUTED metrics from a single activity. You must not invent numbers.',
    'Return ONLY a JSON object (no markdown, no prose) with this exact shape:',
    '{',
    '  "summary": string,',
    '  "citedMetrics": [{ "name": string, "value": number }],',
    '  "sessionRecommendation": { "intensity": "rest"|"easy"|"moderate"|"hard", "rationale": string },',
    '  "keyObservations": string[]',
    '}',
    'Rules: cite only metrics that were provided, with their exact values. Respect safety:',
    'do not recommend a hard session when ACWR is caution/high-risk or when decoupling is notable (>5%).',
    'If training load is hrTSS, state that it is an approximation. If ACWR is unavailable, do not mention it.',
  ].join('\n');
}

function metricsForPrompt(m: Metrics): string {
  return JSON.stringify(
    {
      durationSec: m.durationSec,
      totalDistanceM: m.totalDistanceM,
      avgHr: m.avgHr,
      maxHr: m.maxHr,
      avgPower: m.avgPower,
      maxPower: m.maxPower,
      normalizedPower: m.normalizedPower,
      intensityFactor: m.intensityFactor,
      tss: m.tss,
      hrTss: m.hrTss,
      hrTssIsApproximation: m.hrTssIsApproximation,
      decoupling: m.decoupling,
      acwr: m.acwr,
      notes: m.notes,
    },
    null,
    2
  );
}

function parseReport(raw: string): CoachingReport | null {
  let s = raw.trim();
  // strip accidental code fences
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  // grab the outermost object if the model added stray text
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first !== -1 && last !== -1) s = s.slice(first, last + 1);
  try {
    return JSON.parse(s) as CoachingReport;
  } catch {
    return null;
  }
}

export async function runCoachingAgent(
  metrics: Metrics,
  generate: GenerateFn,
  maxRetries = 3
): Promise<AgentResult> {
  const messages: { role: 'user' | 'assistant'; content: string }[] = [
    {
      role: 'user',
      content: `${systemPrompt()}\n\nCOMPUTED METRICS:\n${metricsForPrompt(metrics)}`,
    },
  ];

  const attempts: Attempt[] = [];

  for (let n = 1; n <= maxRetries + 1; n++) {
    const raw = await generate(messages);
    const report = parseReport(raw);

    if (!report) {
      attempts.push({ n, raw, parsedOk: false, validation: null });
      messages.push({ role: 'assistant', content: raw });
      messages.push({
        role: 'user',
        content: 'That was not valid JSON. Return ONLY the JSON object in the required shape, nothing else.',
      });
      continue;
    }

    const validation = validate(report, metrics);
    attempts.push({ n, raw, parsedOk: true, validation });

    if (validation.passed) {
      return { report, passed: true, retries: n - 1, attempts, metrics };
    }

    // Feed the specific failed rules back for regeneration.
    const failed = validation.rules.filter((r) => !r.passed);
    messages.push({ role: 'assistant', content: raw });
    messages.push({
      role: 'user',
      content:
        'Your report failed validation on these rules. Fix ALL of them and return corrected JSON only:\n' +
        failed.map((r) => `- [${r.id}] ${r.reason}`).join('\n'),
    });
  }

  // Exhausted retries. Return the last parsed report (if any) but flagged as not passed.
  const lastWithReport = [...attempts].reverse().find((a) => a.parsedOk);
  const report = lastWithReport ? parseReport(lastWithReport.raw) : null;
  return { report, passed: false, retries: maxRetries, attempts, metrics };
}
