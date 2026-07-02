// app/api/analyze/route.ts
import Anthropic from '@anthropic-ai/sdk';
import { parseFit } from '../../../lib/parse.ts';
import { computeMetrics, type FitRecord } from '../../../lib/metrics.ts';
import { runCoachingAgent, type GenerateFn } from '../../../lib/agent.ts';

export const runtime = 'nodejs';
export const maxDuration = 60;

// Latest Sonnet. Override with ANTHROPIC_MODEL if the string changes.
const MODEL = process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-5';
const MAX_RETRIES = Number(process.env.AGENT_MAX_RETRIES ?? 3);

function makeGenerate(client: Anthropic): GenerateFn {
  return async (messages) => {
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 1024,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
    });
    return res.content
      .map((b) => (b.type === 'text' ? b.text : ''))
      .join('')
      .trim();
  };
}

export async function POST(req: Request) {
  try {
    const form = await req.formData();

    const ftp = numOrUndef(form.get('ftp'));
    const thresholdHr = numOrUndef(form.get('thresholdHr'));
    const loadHistory = parseHistory(form.get('loadHistory'));

    // Records come from an uploaded .fit OR the synthetic demo payload.
    let records: FitRecord[];
    const file = form.get('file');
    const synthetic = form.get('syntheticRecords');

    if (file && typeof file !== 'string') {
      const buf = Buffer.from(await (file as File).arrayBuffer());
      records = await parseFit(buf);
    } else if (typeof synthetic === 'string' && synthetic.trim()) {
      records = JSON.parse(synthetic).map((r: any) => ({ ...r, timestamp: new Date(r.timestamp) }));
    } else {
      return json({ error: 'Provide a .fit file or syntheticRecords.' }, 400);
    }

    const metrics = computeMetrics({ records, ftp, thresholdHr, loadHistory });

    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return json({ error: 'ANTHROPIC_API_KEY is not set on the server.' }, 500);

    const client = new Anthropic({ apiKey });
    const result = await runCoachingAgent(metrics, makeGenerate(client), MAX_RETRIES);

    return json(result, 200);
  } catch (e: any) {
    return json({ error: e?.message ?? 'Unexpected error' }, 500);
  }
}

function numOrUndef(v: FormDataEntryValue | null): number | undefined {
  if (typeof v !== 'string' || v.trim() === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function parseHistory(v: FormDataEntryValue | null): { date: string; tss: number }[] | undefined {
  if (typeof v !== 'string' || v.trim() === '') return undefined;
  try {
    const arr = JSON.parse(v);
    if (!Array.isArray(arr)) return undefined;
    return arr
      .filter((x) => x && typeof x.date === 'string' && Number.isFinite(Number(x.tss)))
      .map((x) => ({ date: x.date, tss: Number(x.tss) }));
  } catch {
    return undefined;
  }
}

function json(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
