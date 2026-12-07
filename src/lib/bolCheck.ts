/**
 * The bill of lading (BOL) against the rate confirmation (RC). The AI only READS: the BOL pages as pictures, and the
 * RC's weight, pieces and commodity from its text. Whether they agree is decided here, in plain code, so the same
 * answers always give the same verdict. A value missing on either side is never a mismatch: only two values that
 * contradict each other are.
 */
import { inReadingOrder, isDeliveryPaper, scanKind, type PdfPage, type Stop } from '@/lib/rateCon';

/** Most page pictures sent for one invoice. */
export const MOST_BOL_PICTURES = 4;

/** Where one end of the haul was, as written on a BOL. */
export interface BolPlace {
  name?: string | null;
  city?: string | null;
  state?: string | null;
}

/** One page picture, as the AI read it. */
export interface BolPicture {
  isBol: boolean;
  kind?: string;
  shipper?: BolPlace | null;
  consignee?: BolPlace | null;
  /** YYYY-MM-DD */
  shipDate?: string | null;
  deliveryDate?: string | null;
  references?: string[] | null;
  weight?: number | null;
  pieces?: number | null;
  commodity?: string | null;
  shipperSigned?: boolean | null;
  receiverSigned?: boolean | null;
  legible?: boolean | null;
}

export interface BolRead {
  pictures: BolPicture[];
}

/** What the rate confirmation said, from the reader (stops, load) and the AI (weight, pieces, commodity). */
export interface RcFacts {
  stops: Pick<Stop, 'type' | 'place' | 'date' | 'refs'>[];
  loads: string[];
  /** Other numbers written on the RC beside the stops (PO, pickup #, BOL #). */
  refs?: string[];
  weight?: number | null;
  pieces?: number | null;
  commodity?: string | null;
}

export interface BolFinding {
  /** `warning`: the two papers disagree. `note`: worth knowing, not wrong by itself. */
  level: 'warning' | 'note';
  topic: 'place' | 'date' | 'reference' | 'weight' | 'pieces' | 'commodity' | 'signature';
  text: string;
}

export interface BolVerdict {
  /** How many of the pictures were a BOL the AI could read. */
  bols: number;
  findings: BolFinding[];
}

// ---- which pages to show the AI ----

/**
 * The pages after the invoice that may be bills of lading: those whose wording says so, delivery papers, and pages
 * that are only a picture (a scanned BOL has no text to label it). Rate confirmation pages are left out.
 */
export function bolCandidates(pages: PdfPage[]): PdfPage[] {
  const out: PdfPage[] = [];
  for (const { page } of inReadingOrder(pages).slice(1)) {
    if (page.invoice) continue;
    const blank = page.lines.every((line) => line.trim() === '');
    const kind = blank ? null : scanKind(page);
    if (kind === 'RC') continue;
    if (blank || kind === 'BOL' || isDeliveryPaper(page.lines)) out.push(page);
  }
  // A real BOL page first (it is the one worth seeing if the cap cuts), then the pictures.
  const named = out.filter((p) => !p.lines.every((l) => l.trim() === ''));
  return [...named, ...out.filter((p) => !named.includes(p))].slice(0, MOST_BOL_PICTURES);
}

// ---- comparing ----

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
const DAY = 86_400_000;
const days = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY;
const isDate = (d: unknown): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
const num = (n: unknown): number | null => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null);

/** "Dallas, TX" as a city and a state. */
function splitPlace(place: string): { city: string; state: string } {
  const m = /^(.*?),?\s*([A-Za-z]{2})\.?$/.exec(place.trim());
  return m ? { city: squash(m[1]), state: m[2].toUpperCase() } : { city: squash(place), state: '' };
}

/** Whether a BOL's place is the RC's. Same state, and a city that is the same or contains the other ("Fort Worth" and "Ft Worth" differ: that is a look). */
function samePlace(rc: string, bol: BolPlace): boolean {
  const want = splitPlace(rc);
  const city = squash(bol.city ?? '');
  const state = (bol.state ?? '').trim().toUpperCase();
  if (!city && !state) return true;
  if (want.state && state && want.state !== state) return false;
  if (!want.city || !city) return true;
  return want.city === city || want.city.includes(city) || city.includes(want.city);
}

const placeText = (p: BolPlace) => [p.city, p.state].filter(Boolean).join(', ') || p.name || 'a place';
const hasPlace = (p: BolPlace | null | undefined): p is BolPlace => Boolean(p && (squash(p.city ?? '') || (p.state ?? '').trim()));

/** Words of four letters or more, to tell whether two commodity descriptions are about the same goods. */
const goodsWords = (text: string) => new Set(text.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4));

/** BOL dates are the days things happened, RC dates are appointments: a couple of days apart is normal. */
const PICKUP_DAYS = 2;
const DELIVERY_DAYS = 3;
/** A BOL weight is the scale's, an RC weight is often an estimate: heavier than the RC by more than this is a look. */
const HEAVIER_SHARE = 0.1;
/** Lighter than the RC by more than this is a look. */
const LIGHTER_SHARE = 0.25;

const sameState = (rcPlace: string, bol: BolPlace) => {
  const want = splitPlace(rcPlace).state;
  const state = (bol.state ?? '').trim().toUpperCase();
  return Boolean(want) && want === state;
};

export function compareBol(rc: RcFacts, read: BolRead): BolVerdict {
  const bols = read.pictures.filter((p) => p.isBol && p.legible !== false);
  const findings: BolFinding[] = [];
  const add = (f: BolFinding) => findings.push(f);
  if (rc.stops.length === 0 || bols.length === 0) return { bols: bols.length, findings };
  const pickups = rc.stops.filter((s) => s.type === 'pickup');
  const deliveries = rc.stops.filter((s) => s.type === 'delivery');
  /** One load can have several BOLs (a split shipment, or a cross-dock): the RC's totals are then their sum. */
  const several = bols.length > 1 || rc.stops.length > 2;

  // The numbers: a number on the BOL that is the RC's load or a reference on it says this is the load's own paper.
  const rcRefs = [...rc.loads, ...(rc.refs ?? []), ...rc.stops.flatMap((s) => (s.refs ?? []).map((r) => r.value))].map(squash).filter((r) => r.length >= 4);
  const bolRefs = bols.flatMap((b) => b.references ?? []).map(String).filter((r) => squash(r).length >= 4);
  const sameNumber = bolRefs.some((b) => rcRefs.some((r) => squash(b) === r));

  // Weight and pieces first: they are also evidence that the BOL is this load's. Several BOLs add up to the RC's total.
  const rcWeight = num(rc.weight);
  const weights = bols.map((b) => num(b.weight)).filter((w): w is number => w != null);
  const sumWeight = weights.reduce((a, b) => a + b, 0);
  const weightOk = (bol: number) => (bol > rcWeight! ? (bol - rcWeight!) / rcWeight! <= HEAVIER_SHARE : (rcWeight! - bol) / rcWeight! <= LIGHTER_SHARE);
  const weightFits = Boolean(rcWeight && weights.length && (weights.some(weightOk) || (weights.length > 1 && weightOk(sumWeight))));
  const rcPieces = num(rc.pieces);
  const pieces = bols.map((b) => num(b.pieces)).filter((p): p is number => p != null);
  const sumPieces = pieces.reduce((a, b) => a + b, 0);
  const piecesFit = Boolean(rcPieces && pieces.length && (pieces.includes(rcPieces) || sumPieces === rcPieces));
  /** Something besides the places says this paper belongs to this load. */
  const sameLoad = sameNumber || weightFits || piecesFit;

  /** The places the BOLs themselves name: a BOL may start where another one ended (a cross-dock). */
  const bolPlaces = bols.flatMap((b, i) => [b.shipper, b.consignee].map((p) => ({ p, i }))).filter((x): x is { p: BolPlace; i: number } => hasPlace(x.p));
  const knownPlace = (place: BolPlace, own: number) => rc.stops.some((s) => samePlace(s.place, place)) || bolPlaces.some((x) => x.i !== own && samePlace(placeText(x.p), place));

  bols.forEach((bol, own) => {
    // A BOL whose consignee is the RC's pickup is the paper of the leg before this haul (a mill's BOL to the warehouse the
    // carrier picked up at): its places are not this haul's, so they are only a note.
    const earlierLeg = hasPlace(bol.consignee) && pickups.some((s) => samePlace(s.place, bol.consignee!)) && !(hasPlace(bol.shipper) && knownPlace(bol.shipper, own));
    if (earlierLeg) {
      add({ level: 'note', topic: 'place', text: `The BOL goes from ${placeText(bol.shipper ?? {})} to ${placeText(bol.consignee!)}, which is the RC's pickup: it looks like the BOL of the leg before this haul.` });
    } else {
      // Places: each end of the BOL must be a stop of the RC (or the end of another BOL of the same load).
      for (const [end, place, where] of [
        ['shipper', bol.shipper, pickups],
        ['consignee', bol.consignee, deliveries],
      ] as const) {
        if (!hasPlace(place) || where.length === 0 || knownPlace(place, own)) continue;
        // The same state as one of the RC's stops, on a BOL that is otherwise this load's, is a neighbouring town.
        const neighbour = rc.stops.some((s) => sameState(s.place, place)) && sameLoad;
        const aside = sameNumber ? ' The BOL carries a number from the RC, so it is probably this load’s paper.' : neighbour ? ' Same state, and the weight or piece count agrees: probably a neighbouring town.' : '';
        add({
          level: sameNumber || neighbour ? 'note' : 'warning',
          topic: 'place',
          text: `The BOL's ${end} is in ${placeText(place)}; the RC ${end === 'shipper' ? 'picks up' : 'delivers'} in ${where.map((s) => s.place).join(' / ')}.${aside}`,
        });
      }
    }
    // Dates.
    const pickupDates = pickups.map((s) => s.date).filter(isDate);
    if (isDate(bol.shipDate) && pickupDates.length && !pickupDates.some((d) => days(d, bol.shipDate!) <= PICKUP_DAYS)) {
      add({ level: 'warning', topic: 'date', text: `The BOL was shipped ${bol.shipDate}; the RC picks up ${pickupDates.join(' / ')}.` });
    }
    const deliveryDates = deliveries.map((s) => s.date).filter(isDate);
    if (isDate(bol.deliveryDate) && deliveryDates.length && !deliveryDates.some((d) => days(d, bol.deliveryDate!) <= DELIVERY_DAYS)) {
      add({ level: 'warning', topic: 'date', text: `The BOL shows delivery on ${bol.deliveryDate}; the RC delivers ${deliveryDates.join(' / ')}.` });
    }
    if (bol.shipperSigned === false) add({ level: 'note', topic: 'signature', text: 'The shipper has not signed the BOL.' });
    if (bol.receiverSigned === false) add({ level: 'note', topic: 'signature', text: 'The receiver has not signed the BOL.' });
  });

  // References: a BOL often carries only the shipper's PO, so no overlap is a note, not a warning.
  if (rcRefs.length && bolRefs.length && !bolRefs.some((b) => rcRefs.some((r) => squash(b).includes(r) || r.includes(squash(b))))) {
    add({ level: 'note', topic: 'reference', text: `None of the BOL's numbers (${[...new Set(bolRefs)].slice(0, 5).join(', ')}) is the RC's load or a reference on it (${[...new Set(rcRefs)].slice(0, 5).join(', ')}).` });
  }

  // Weight and pieces, only when both papers have them. Lighter, or fewer pieces, with several BOLs may only mean that
  // the packet does not hold every BOL of the load: a note. Heavier, or more pieces, is a warning.
  if (rcWeight && weights.length && !weightFits) {
    const total = weights.length > 1 ? sumWeight : weights[0];
    const text = `The BOL${weights.length > 1 ? 's weigh' : ' weighs'} ${Math.round(total).toLocaleString('en-US')} lb${weights.length > 1 ? ' together' : ''}; the RC says ${rcWeight.toLocaleString('en-US')} lb.`;
    add({ level: total < rcWeight && several ? 'note' : 'warning', topic: 'weight', text });
  }
  if (rcPieces && pieces.length && !piecesFit) {
    const total = pieces.length > 1 ? sumPieces : pieces[0];
    const text = `The BOL${pieces.length > 1 ? 's have' : ' has'} ${total} pieces${pieces.length > 1 ? ' together' : ''}; the RC says ${rcPieces}.`;
    add({ level: total < rcPieces && several ? 'note' : 'warning', topic: 'pieces', text });
  }
  const rcGoods = goodsWords(rc.commodity ?? '');
  const bolGoods = goodsWords(bols.map((b) => b.commodity ?? '').join(' '));
  if (rcGoods.size && bolGoods.size && ![...bolGoods].some((w) => rcGoods.has(w))) {
    add({ level: 'note', topic: 'commodity', text: `The BOL's goods (${bols.map((b) => b.commodity).filter(Boolean).join(' / ')}) are not the RC's (${rc.commodity}).` });
  }
  return { bols: bols.length, findings };
}

// ---- the rate confirmation, double-checked by the AI before the BOL is looked at ----

/** One item the AI read from the RC, with the words it took it from. */
interface Quoted<T> {
  value?: T | null;
  quote?: string | null;
}
interface AiStop {
  place?: string | null;
  date?: string | null;
  quote?: string | null;
}
/** What the AI read from the RC's text (see the rc_facts mode of the rate-con-ai function). */
export interface RcAiRead {
  pickups?: AiStop[] | null;
  deliveries?: AiStop[] | null;
  load?: Quoted<string> | null;
  references?: Quoted<string>[] | null;
  weight?: Quoted<number> | null;
  pieces?: Quoted<number> | null;
  commodity?: Quoted<string> | null;
}

/** One line of the detail view: what the reader found, what the AI found, and what the BOL check used. */
export interface RcRow {
  field: string;
  reader: string;
  ai: string;
  used: string;
  /** `agree`: both found it. `filled`: only the AI found it. `differ`: they disagree (both are used). `unverified`: the AI's words are not on the RC, so it is ignored. `missing`: neither found it. */
  status: 'agree' | 'filled' | 'differ' | 'unverified' | 'missing';
}

export interface RcMerged {
  facts: RcFacts;
  rows: RcRow[];
  /** At least one pickup and one delivery are known, so a BOL can be compared. */
  complete: boolean;
}

/** An answer counts only when the words it was taken from really are on the RC. */
export function quoteOnRc(quote: string | null | undefined, rcText: string): boolean {
  const q = squash(quote ?? '');
  return q.length >= 3 && squash(rcText).includes(q);
}
const digitsOf = (n: unknown) => String(n ?? '').replace(/\D/g, '');
/** A number counts only when its digits are in the words it was taken from. */
const numberQuoted = (q: Quoted<number> | null | undefined, rcText: string): number | null => {
  const n = num(q?.value);
  return n != null && quoteOnRc(q?.quote, rcText) && digitsOf(q?.quote).includes(digitsOf(Math.round(n))) ? n : null;
};

const stopText = (s: { place: string; date?: string | null }) => `${s.place}${s.date ? ` · ${s.date}` : ''}`;
const sameStopPlace = (a: string, b: string) => {
  const [x, y] = [splitPlace(a), splitPlace(b)];
  if (x.state && y.state && x.state !== y.state) return false;
  return x.city === y.city || (x.city !== '' && y.city !== '' && (x.city.includes(y.city) || y.city.includes(x.city)));
};

/**
 * What the reader found on the RC, completed and checked by the AI: what the reader missed is filled in, what the two
 * read differently is kept from both (either may be right), and an AI answer whose words are not on the RC is dropped.
 */
export function mergeRc(reader: { stops: Stop[]; load: string | null }, billedLoad: string, ai: RcAiRead | null, rcText: string): RcMerged {
  const rows: RcRow[] = [];
  const stops: RcFacts['stops'] = reader.stops.map((s) => ({ type: s.type, place: s.place, date: s.date, refs: s.refs }));

  for (const type of ['pickup', 'delivery'] as const) {
    const mine = stops.filter((s) => s.type === type);
    const theirs = ((type === 'pickup' ? ai?.pickups : ai?.deliveries) ?? []).filter((s) => (s.place ?? '').trim() !== '' && quoteOnRc(s.quote, rcText));
    const dropped = ((type === 'pickup' ? ai?.pickups : ai?.deliveries) ?? []).length - theirs.length;
    let status: RcRow['status'] = mine.length || theirs.length ? 'agree' : dropped ? 'unverified' : 'missing';
    for (const t of theirs) {
      const place = t.place!.trim();
      const date = isDate(t.date) ? t.date : null;
      const match = mine.find((m) => sameStopPlace(m.place, place));
      if (match) {
        if (!match.date && date) match.date = date;
      } else {
        stops.push({ type, place, date: date ?? undefined });
        status = mine.length ? 'differ' : 'filled';
      }
    }
    // The reader's stops the AI did not list (only when the AI listed some).
    if (theirs.length && mine.some((m) => !theirs.some((t) => sameStopPlace(m.place, t.place!)))) status = 'differ';
    rows.push({
      field: type === 'pickup' ? 'Pickup' : 'Delivery',
      reader: mine.map(stopText).join(' / ') || '–',
      ai: theirs.map((t) => stopText({ place: t.place!.trim(), date: isDate(t.date) ? t.date : null })).join(' / ') || (dropped ? 'not found on the RC' : '–'),
      used: stops.filter((s) => s.type === type).map(stopText).join(' / ') || '–',
      status,
    });
  }

  // Dates the reader missed, filled from the AI where the place is the same (counted in the Pickup / Delivery rows above).
  const loads = [reader.load ?? '', billedLoad].filter((l) => l.trim() !== '');
  const aiLoad = ai?.load?.value && quoteOnRc(ai.load.quote, rcText) ? String(ai.load.value).trim() : '';
  let loadStatus: RcRow['status'] = reader.load && aiLoad ? (squash(reader.load) === squash(aiLoad) ? 'agree' : 'differ') : reader.load ? 'agree' : aiLoad ? 'filled' : ai?.load?.value ? 'unverified' : 'missing';
  if (aiLoad && !loads.some((l) => squash(l) === squash(aiLoad))) loads.push(aiLoad);
  if (loadStatus === 'agree' && !aiLoad && ai) loadStatus = 'agree';
  rows.push({ field: 'Load #', reader: reader.load || '–', ai: aiLoad || (ai?.load?.value ? 'not found on the RC' : '–'), used: loads.join(' / ') || '–', status: loadStatus });

  const refs = (ai?.references ?? []).filter((r) => r.value && quoteOnRc(r.quote, rcText)).map((r) => String(r.value).trim());
  const stopRefs = reader.stops.flatMap((s) => (s.refs ?? []).map((r) => r.value));
  rows.push({ field: 'Other numbers', reader: [...new Set(stopRefs)].join(', ') || '–', ai: [...new Set(refs)].join(', ') || '–', used: [...new Set([...stopRefs, ...refs])].join(', ') || '–', status: refs.length || stopRefs.length ? (stopRefs.length && refs.length ? 'agree' : refs.length ? 'filled' : 'agree') : 'missing' });

  const weight = numberQuoted(ai?.weight, rcText);
  const pieces = numberQuoted(ai?.pieces, rcText);
  const commodity = ai?.commodity?.value && quoteOnRc(ai.commodity.quote, rcText) ? String(ai.commodity.value).trim() : null;
  const aiOnly = (label: string, shown: string | null, said: unknown): RcRow => ({ field: label, reader: 'not read by the reader', ai: shown ?? (said ? 'not found on the RC' : '–'), used: shown ?? '–', status: shown ? 'filled' : said ? 'unverified' : 'missing' });
  rows.push(aiOnly('Weight', weight ? `${weight.toLocaleString('en-US')} lb` : null, ai?.weight?.value));
  rows.push(aiOnly('Pieces', pieces ? String(pieces) : null, ai?.pieces?.value));
  rows.push(aiOnly('Commodity', commodity, ai?.commodity?.value));

  const complete = stops.some((s) => s.type === 'pickup') && stops.some((s) => s.type === 'delivery');
  return { facts: { stops, loads, refs, weight, pieces, commodity }, rows, complete };
}

// ---- the report kept for each invoice ----

export type BolStatus = 'matches' | 'differs' | 'no_bol' | 'rc_incomplete' | 'unreadable' | 'failed';

/** Everything the BOL check read and decided for one invoice: what the detail view shows. */
export interface BolReport {
  invoiceNo: string;
  broker: string;
  status: BolStatus;
  /** The reason, when there was no comparison. */
  note?: string;
  rc: RcRow[];
  pictures: BolPicture[];
  findings: BolFinding[];
  /** The models that read the RC and the BOL. */
  models?: { rc?: string; bol?: string };
}

/** The outcome with the BOL check counted in: a disagreement is a warning, and never replaces a worse verdict. */
export function withBol<T extends { level: 'ok' | 'warning' | 'error'; kind?: string; label?: string; message: string; compared: boolean }>(outcome: T, report: BolReport): T {
  const warnings = report.findings.filter((f) => f.level === 'warning');
  if (report.status !== 'differs' || warnings.length === 0) return outcome;
  const text = `BOL differs from the RC: ${warnings.map((w) => w.text).join(' ')}`;
  if (outcome.level !== 'ok') return { ...outcome, message: `${outcome.message ? `${outcome.message} ` : ''}${text}` };
  return { ...outcome, level: 'warning', kind: 'bol_mismatch', label: 'BOL differs from RC', message: text, compared: true };
}
