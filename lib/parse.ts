// lib/parse.ts
// Wraps `fit-file-parser` and normalizes to the FitRecord shape metrics.ts expects.
import FitParser from 'fit-file-parser';
import type { FitRecord } from './metrics.ts';

interface RawRecord {
  timestamp?: Date | string;
  heart_rate?: number;
  power?: number;
  speed?: number;         // m/s (we request meters/second below)
  distance?: number;      // meters
  cadence?: number;
  altitude?: number;
  enhanced_altitude?: number;
}

export async function parseFit(buffer: Buffer): Promise<FitRecord[]> {
  const parser = new (FitParser as any)({
    force: true,
    speedUnit: 'm/s',
    lengthUnit: 'm',
    elapsedRecordField: true,
    mode: 'list',
  });

  const data: { records?: RawRecord[] } = await new Promise((resolve, reject) => {
    parser.parse(buffer, (err: Error | null, d: any) => {
      if (err) reject(err);
      else resolve(d);
    });
  });

  const raw = data.records ?? [];
  const records: FitRecord[] = raw
    .filter((r) => r.timestamp != null)
    .map((r) => ({
      timestamp: r.timestamp instanceof Date ? r.timestamp : new Date(r.timestamp as string),
      heartRate: r.heart_rate,
      power: r.power,
      speed: r.speed,
      distance: r.distance,
      cadence: r.cadence,
      altitude: r.altitude ?? r.enhanced_altitude,
    }))
    .filter((r) => !Number.isNaN(r.timestamp.getTime()));

  if (records.length < 2) {
    throw new Error('No usable records found in .fit file.');
  }
  return records;
}
