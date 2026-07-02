// lib/metrics.ts
// Pure, deterministic metric computation. No I/O, no LLM, no framework imports.
// Every number the coaching agent is allowed to cite originates here and is unit-tested.

export interface FitRecord {
  timestamp: Date;         // sample time
  heartRate?: number;      // bpm
  power?: number;          // watts
  speed?: number;          // m/s
  distance?: number;       // cumulative meters
  cadence?: number;        // rpm or spm
  altitude?: number;       // meters
}

export interface MetricsInput {
  records: FitRecord[];
  ftp?: number;            // watts
  thresholdHr?: number;    // bpm
  loadHistory?: { date: string; tss: number }[]; // last ~28d, ISO dates
}

export interface Metrics {
  durationSec: number;
  totalDistanceM: number | null;
  avgHr: number | null;
  maxHr: number | null;
  avgPower: number | null;
  maxPower: number | null;

  // power-based (null when no FTP / no power)
  normalizedPower: number | null;
  intensityFactor: number | null;
  tss: number | null;

  // hr-based fallback (null when TSS available or inputs missing)
  hrTss: number | null;
  hrTssIsApproximation: boolean;

  decoupling: {
    percent: number;
    basis: 'power:hr' | 'speed:hr';
    notable: boolean;      // > 5%
  } | null;

  acwr: {
    acute: number;         // sum last 7d
    chronic: number;       // avg weekly load over last 28d
    ratio: number;
    zone: 'detraining' | 'optimal' | 'caution' | 'high-risk';
  } | null;

  notes: string[];         // honest caveats surfaced to UI + LLM
}

const round = (n: number, dp = 2) => {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
};

/** 30-second rolling average of power, then 4th-power mean, then 4th root. */
export function normalizedPower(records: FitRecord[]): number | null {
  const p = records.map((r) => r.power).filter((v): v is number => typeof v === 'number');
  if (p.length < 30) return null; // need at least one full window
  const WINDOW = 30;
  const rolling: number[] = [];
  for (let i = WINDOW - 1; i < p.length; i++) {
    let sum = 0;
    for (let j = i - WINDOW + 1; j <= i; j++) sum += p[j];
    rolling.push(sum / WINDOW);
  }
  const fourthMean = rolling.reduce((s, v) => s + v ** 4, 0) / rolling.length;
  return round(fourthMean ** 0.25);
}

/** First-half vs second-half efficiency (Friel Pw:HR method). Positive % = drift/fatigue. */
export function aerobicDecoupling(
  records: FitRecord[]
): { percent: number; basis: 'power:hr' | 'speed:hr'; notable: boolean } | null {
  const hasPower = records.some((r) => typeof r.power === 'number');
  const basis: 'power:hr' | 'speed:hr' = hasPower ? 'power:hr' : 'speed:hr';

  const usable = records.filter((r) => {
    const num = hasPower ? r.power : r.speed;
    return typeof num === 'number' && typeof r.heartRate === 'number' && r.heartRate > 0;
  });
  if (usable.length < 4) return null;

  const mid = Math.floor(usable.length / 2);
  const eff = (arr: FitRecord[]) => {
    let sum = 0;
    for (const r of arr) sum += (hasPower ? r.power! : r.speed!) / r.heartRate!;
    return sum / arr.length;
  };
  const eff1 = eff(usable.slice(0, mid));
  const eff2 = eff(usable.slice(mid));
  if (eff1 === 0) return null;

  const percent = round(((eff1 - eff2) / eff1) * 100);
  return { percent, basis, notable: percent > 5 };
}

/** Acute:chronic workload ratio from a TSS history. Reference "now" = most recent history date. */
export function acwr(
  history: { date: string; tss: number }[]
): Metrics['acwr'] {
  if (!history || history.length === 0) return null;
  const parsed = history
    .map((h) => ({ t: new Date(h.date).getTime(), tss: h.tss }))
    .filter((h) => Number.isFinite(h.t) && Number.isFinite(h.tss));
  if (parsed.length === 0) return null;

  const now = Math.max(...parsed.map((h) => h.t));
  const DAY = 86_400_000;
  const within = (days: number) => parsed.filter((h) => now - h.t < days * DAY);

  const acute = within(7).reduce((s, h) => s + h.tss, 0);
  const chronic28 = within(28).reduce((s, h) => s + h.tss, 0);
  const chronic = chronic28 / 4; // avg weekly load
  const ratio = chronic > 0 ? round(acute / chronic) : 0;

  let zone: 'detraining' | 'optimal' | 'caution' | 'high-risk';
  if (ratio < 0.8) zone = 'detraining';
  else if (ratio <= 1.3) zone = 'optimal';
  else if (ratio <= 1.5) zone = 'caution';
  else zone = 'high-risk';

  return { acute: round(acute), chronic: round(chronic), ratio, zone };
}

export function computeMetrics(input: MetricsInput): Metrics {
  const { records, ftp, thresholdHr, loadHistory } = input;
  const notes: string[] = [];

  if (records.length < 2) {
    throw new Error('Not enough records to compute metrics (need >= 2).');
  }

  const t0 = records[0].timestamp.getTime();
  const tN = records[records.length - 1].timestamp.getTime();
  const durationSec = Math.max(0, Math.round((tN - t0) / 1000));

  const hrs = records.map((r) => r.heartRate).filter((v): v is number => typeof v === 'number' && v > 0);
  const pws = records.map((r) => r.power).filter((v): v is number => typeof v === 'number');
  const dists = records.map((r) => r.distance).filter((v): v is number => typeof v === 'number');

  const avg = (a: number[]) => (a.length ? round(a.reduce((s, v) => s + v, 0) / a.length) : null);
  const max = (a: number[]) => (a.length ? Math.max(...a) : null);

  const avgHr = avg(hrs);
  const maxHr = max(hrs);
  const avgPower = avg(pws);
  const maxPower = max(pws);
  const totalDistanceM = dists.length ? round(Math.max(...dists) - Math.min(...dists)) : null;

  // Power-based load
  let np: number | null = null;
  let intensityFactor: number | null = null;
  let tss: number | null = null;
  const hasPower = pws.length >= 30;

  if (hasPower) {
    np = normalizedPower(records);
    if (np !== null && ftp && ftp > 0) {
      intensityFactor = round(np / ftp);
      // TSS = (durationSec * NP * IF) / (FTP * 3600) * 100
      tss = round((durationSec * np * intensityFactor) / (ftp * 3600) * 100);
    } else if (np !== null && !ftp) {
      notes.push('Power present but FTP not provided — cannot compute IF/TSS.');
    }
  }

  // HR fallback load (only when power TSS not available)
  let hrTss: number | null = null;
  let hrTssIsApproximation = false;
  if (tss === null && avgHr !== null && thresholdHr && thresholdHr > 0) {
    // APPROXIMATION. Mirrors TSS = hours * IF^2 * 100, using an HR-intensity proxy
    // IF_hr = avgHR / thresholdHR. This is deliberately crude: HR is not linear with
    // metabolic intensity, ignores cardiac drift, and uses average (not normalized) HR.
    // Documented and surfaced as an approximation; power TSS is always preferred.
    const durationHr = durationSec / 3600;
    const ifHr = avgHr / thresholdHr;
    hrTss = round(durationHr * ifHr ** 2 * 100);
    hrTssIsApproximation = true;
    notes.push('No power TSS available — reporting hrTSS, an approximation (formula: hours × (avgHR/thresholdHR)² × 100).');
  }

  if (tss === null && hrTss === null) {
    notes.push('Insufficient inputs for any training-load score (need power+FTP, or HR+threshold HR).');
  }

  const decoupling = aerobicDecoupling(records);

  const acwrResult = acwr(loadHistory ?? []);
  if (!loadHistory || loadHistory.length === 0) {
    notes.push('No load history provided — ACWR skipped (reported honestly as unavailable).');
  }

  return {
    durationSec,
    totalDistanceM,
    avgHr,
    maxHr,
    avgPower,
    maxPower,
    normalizedPower: np,
    intensityFactor,
    tss,
    hrTss,
    hrTssIsApproximation,
    decoupling,
    acwr: acwrResult,
    notes,
  };
}
