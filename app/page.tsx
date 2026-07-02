'use client';

import { useState } from 'react';

type RuleResult = { id: string; passed: boolean; reason: string };
type Validation = { passed: boolean; rules: RuleResult[] };
type Attempt = { n: number; raw: string; parsedOk: boolean; validation: Validation | null };
type Report = {
  summary: string;
  citedMetrics: { name: string; value: number }[];
  sessionRecommendation: { intensity: string; rationale: string };
  keyObservations: string[];
};
type Metrics = Record<string, any>;
type AgentResult = {
  report: Report | null;
  passed: boolean;
  retries: number;
  attempts: Attempt[];
  metrics: Metrics;
  error?: string;
};

// --- demo aid: synthesize records so the loop is demoable without a Garmin file ---
function syntheticRide() {
  const start = Date.now() - 3600_000;
  const recs = [];
  for (let i = 0; i <= 3600; i++) {
    const drift = i / 3600; // cardiac drift over the hour
    recs.push({
      timestamp: new Date(start + i * 1000).toISOString(),
      power: Math.round(205 + Math.sin(i / 40) * 12),
      heart_rate: undefined,
      heartRate: Math.round(140 + drift * 22 + Math.sin(i / 55) * 3),
      speed: 9.5,
      distance: i * 9.5,
      cadence: 88,
    });
  }
  return recs;
}
function sampleHistory() {
  const out = [];
  for (let d = 0; d < 28; d++) {
    const date = new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
    out.push({ date, tss: d < 7 ? 95 : 45 }); // recent spike -> caution/high-risk ACWR
  }
  return out;
}

export default function Page() {
  const [ftp, setFtp] = useState('230');
  const [thresholdHr, setThresholdHr] = useState('165');
  const [history, setHistory] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<AgentResult | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function run(useSynthetic: boolean) {
    setLoading(true);
    setErr(null);
    setResult(null);
    try {
      const fd = new FormData();
      if (ftp) fd.set('ftp', ftp);
      if (thresholdHr) fd.set('thresholdHr', thresholdHr);
      if (history.trim()) fd.set('loadHistory', history.trim());
      if (useSynthetic) {
        fd.set('syntheticRecords', JSON.stringify(syntheticRide()));
        if (!history.trim()) fd.set('loadHistory', JSON.stringify(sampleHistory()));
      } else if (file) {
        fd.set('file', file);
      } else {
        setErr('Upload a .fit file or use the synthetic sample.');
        setLoading(false);
        return;
      }
      const res = await fetch('/api/analyze', { method: 'POST', body: fd });
      const data: AgentResult = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || `Request failed (${res.status})`);
      setResult(data);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="wrap">
      <header className="head">
        <div className="eyebrow">agentic loop · generate → validate → correct</div>
        <h1>FIT Coaching Agent</h1>
        <p className="lede">
          Metrics are computed by deterministic, unit-tested code. An LLM writes the coaching advice, and a{' '}
          <strong>separate validator</strong> checks that advice against the numbers and safety rules — feeding
          failures back for regeneration until it passes or hits the retry cap.
        </p>
      </header>

      <section className="panel">
        <h2>1 · Inputs</h2>
        <div className="grid">
          <label>
            FTP (watts, optional)
            <input value={ftp} onChange={(e) => setFtp(e.target.value)} inputMode="numeric" />
          </label>
          <label>
            Threshold HR (bpm, optional)
            <input value={thresholdHr} onChange={(e) => setThresholdHr(e.target.value)} inputMode="numeric" />
          </label>
          <label className="full">
            28-day load history — JSON list of {`{date, tss}`} (optional; omit to skip ACWR)
            <textarea
              rows={3}
              placeholder='[{"date":"2025-01-01","tss":60}, ...]'
              value={history}
              onChange={(e) => setHistory(e.target.value)}
            />
          </label>
          <label className="full">
            Garmin .fit file
            <input type="file" accept=".fit" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
        </div>
        <div className="actions">
          <button className="primary" disabled={loading} onClick={() => run(false)}>
            {loading ? 'Running loop…' : 'Analyze .fit file'}
          </button>
          <button className="ghost" disabled={loading} onClick={() => run(true)}>
            Use synthetic sample
          </button>
        </div>
        {err && <div className="error">{err}</div>}
      </section>

      {result && (
        <>
          <section className="panel">
            <h2>2 · Computed metrics <span className="tag">deterministic</span></h2>
            <MetricsView m={result.metrics} />
            {result.metrics.notes?.length > 0 && (
              <ul className="notes">
                {result.metrics.notes.map((n: string, i: number) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel">
            <h2>
              3 · Agent loop{' '}
              <span className={`tag ${result.passed ? 'ok' : 'bad'}`}>
                {result.passed ? 'PASSED' : 'MAX RETRIES — NOT VALIDATED'}
              </span>
              <span className="tag">{result.retries} retries</span>
            </h2>
            <div className="trace">
              {result.attempts.map((a) => (
                <div key={a.n} className="attempt">
                  <div className="attempt-head">
                    <span className="n">Attempt {a.n}</span>
                    {!a.parsedOk && <span className="chip bad">JSON parse failed</span>}
                    {a.validation && (
                      <span className={`chip ${a.validation.passed ? 'ok' : 'bad'}`}>
                        {a.validation.passed ? 'all rules passed' : 'failed validation'}
                      </span>
                    )}
                  </div>
                  {a.validation && (
                    <ul className="rules">
                      {a.validation.rules.map((r) => (
                        <li key={r.id} className={r.passed ? 'pass' : 'fail'}>
                          <span className="mark">{r.passed ? '✓' : '✗'}</span>
                          <span className="rid">{r.id}</span>
                          {!r.passed && <span className="reason">{r.reason}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          </section>

          {result.report && (
            <section className="panel">
              <h2>4 · Coaching report {!result.passed && <span className="tag bad">unvalidated</span>}</h2>
              <p className="summary">{result.report.summary}</p>
              <div className="rec">
                <span className={`intensity ${result.report.sessionRecommendation.intensity}`}>
                  {result.report.sessionRecommendation.intensity}
                </span>
                <span>{result.report.sessionRecommendation.rationale}</span>
              </div>
              {result.report.keyObservations?.length > 0 && (
                <ul className="obs">
                  {result.report.keyObservations.map((o, i) => (
                    <li key={i}>{o}</li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      )}
    </main>
  );
}

function MetricsView({ m }: { m: Metrics }) {
  const rows: [string, any][] = [
    ['Duration', `${Math.floor(m.durationSec / 60)} min`],
    ['Distance', m.totalDistanceM != null ? `${(m.totalDistanceM / 1000).toFixed(2)} km` : '—'],
    ['Avg / Max HR', m.avgHr != null ? `${m.avgHr} / ${m.maxHr} bpm` : '—'],
    ['Avg Power', m.avgPower != null ? `${m.avgPower} W` : '—'],
    ['Normalized Power', m.normalizedPower != null ? `${m.normalizedPower} W` : '—'],
    ['Intensity Factor', m.intensityFactor != null ? m.intensityFactor : '—'],
    ['TSS', m.tss != null ? m.tss : '—'],
    ['hrTSS', m.hrTss != null ? `${m.hrTss} (approx)` : '—'],
    ['Decoupling', m.decoupling ? `${m.decoupling.percent}% ${m.decoupling.notable ? '⚠ notable' : ''}` : '—'],
    ['ACWR', m.acwr ? `${m.acwr.ratio} (${m.acwr.zone})` : '— (no history)'],
  ];
  return (
    <div className="metrics">
      {rows.map(([k, v]) => (
        <div className="metric" key={k}>
          <span className="mk">{k}</span>
          <span className="mv">{String(v)}</span>
        </div>
      ))}
    </div>
  );
}
