import { chosenModel } from '@/lib/aiModel';
/**
 * The BOL check of one invoice, in order: the AI double-checks the rate confirmation (filling what the reader missed),
 * then the AI reads the BOL page pictures with a stronger model, then plain code compares the two. Every step that
 * could not run says why in the report, which the detail view shows.
 */
import { getSupabase } from '@/lib/supabase';
import type { ReadPage } from '@/lib/batchReading';
import { errorMessage } from '@/lib/brokerAi';
import { bolCandidates, compareBol, mergeRc, type BolPicture, type BolReport, type RcAiRead } from '@/lib/bolCheck';
import { drawBolPages } from '@/lib/readInvoiceDocs';
import type { RateCon } from '@/lib/rateCon';
import type { AiUsage } from '@/lib/rateConAi';

async function ask(body: Record<string, unknown>): Promise<{ fields: Record<string, unknown>; usage: AiUsage | null }> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.functions.invoke('rate-con-ai', { body: { ...body, ...chosenModel() } });
  const payload = data as { fields?: Record<string, unknown>; usage?: AiUsage; error?: string } | null;
  if (payload?.error) throw new Error(payload.error);
  if (error) throw new Error((await errorMessage(error)) ?? 'The AI could not be reached.');
  return { fields: payload?.fields ?? {}, usage: payload?.usage ?? null };
}

/** What a failure says, in a sentence for the report. */
const why = (err: unknown) => (err instanceof Error && err.message ? err.message : 'Something went wrong');

export interface BolCheckInput {
  account: { id: number };
  row: { invoice_key: number; invoice_no: string; customer: string };
  pages: ReadPage[];
  rateCon: Pick<RateCon, 'stops' | 'load'>;
  billedLoad: string;
  /** The RC's text, a string per page, the rate confirmation first. */
  rcText: string[];
}

export async function bolCheck(input: BolCheckInput): Promise<BolReport> {
  const { row, pages } = input;
  const base = { invoiceNo: row.invoice_no, broker: row.customer.trim(), rc: [], pictures: [], findings: [] };
  const candidates = bolCandidates(pages);
  // No page that could be a BOL: nothing to read, so the AI is not asked.
  if (candidates.length === 0) return { ...base, status: 'no_bol', note: 'No page in the documents looks like a BOL.' };
  const models: NonNullable<BolReport['models']> = {};

  // 1. The rate confirmation first: the AI double-checks what the reader found and fills what it missed.
  let ai: RcAiRead | null = null;
  let rcFailed = '';
  try {
    const found = await ask({
      mode: 'rc_facts',
      want: ['bol'],
      pages: input.rcText,
      billed: { stops: input.rateCon.stops.map((s) => ({ type: s.type, place: s.place, date: s.date ?? null })), load: input.rateCon.load, billedLoad: input.billedLoad },
    });
    ai = found.fields as RcAiRead;
    if (found.usage) models.rc = found.usage.model;
  } catch (err) {
    rcFailed = why(err);
  }
  const merged = mergeRc(input.rateCon, input.billedLoad, ai, input.rcText.join('\n'));
  const withRc = { ...base, rc: merged.rows, models };
  if (!merged.complete) {
    return { ...withRc, status: 'rc_incomplete', note: `The rate con's pickup and delivery could not be established${rcFailed ? ` (the AI check failed: ${rcFailed})` : ''}, so the BOL was not compared.` };
  }

  // 2. The BOL pages as pictures, read by the stronger model.
  let images: string[] = [];
  try {
    images = await drawBolPages(input.account.id, { invoiceKey: row.invoice_key, invoiceNo: row.invoice_no }, candidates);
  } catch (err) {
    return { ...withRc, status: 'failed', note: `The BOL pages could not be drawn (${why(err)}).` };
  }
  if (images.length === 0) return { ...withRc, status: 'unreadable', note: 'The BOL pages could not be drawn as pictures.' };
  let pictures: BolPicture[] = [];
  try {
    const read = await ask({ mode: 'bol', want: ['bol'], pages: [], images });
    if (read.usage) models.bol = read.usage.model;
    pictures = Array.isArray(read.fields.pictures) ? (read.fields.pictures as BolPicture[]).filter((p) => p && typeof p === 'object') : [];
  } catch (err) {
    return { ...withRc, status: 'failed', note: `The AI could not read the BOL: ${why(err)}` };
  }

  // 3. Plain code compares them.
  const verdict = compareBol(merged.facts, { pictures });
  if (verdict.bols === 0) {
    return { ...withRc, pictures, status: pictures.length ? 'unreadable' : 'no_bol', note: pictures.length ? `The AI looked at ${pictures.length} page${pictures.length === 1 ? '' : 's'} and found no readable BOL.` : 'The AI found no BOL.' };
  }
  return { ...withRc, pictures, findings: verdict.findings, status: verdict.findings.some((f) => f.level === 'warning') ? 'differs' : 'matches' };
}
