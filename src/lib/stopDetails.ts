/**
 * The rest of a stop's address: the facility name and street written above its "City, ST zip", read from where
 * the text sits on the page. Rate cons stack these in one column, some with a label column to the left.
 */
import type { Stop } from '@/lib/rateCon';
import type { Segment, TeachPage } from '@/lib/rateConRules';
import { parseDates, parseReferences, parseTime } from '@/lib/stopTimes';

const STATES =
  'AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|AB|BC|MB|NB|NL|NS|ON|PE|QC|SK';
/** State codes are matched in capitals, so ordinary words such as "in" or "or" are not taken for them. */
const CITY_LINE = new RegExp(`[A-Za-z.]\\s*,\\s*(?:${STATES})\\b|\\b(?:${STATES})\\.?\\s+\\d{5}\\b`);

/** Whether a line ends an address: "City, ST" or "City ST 12345". */
export const isCityLine = (text: string) => CITY_LINE.test(text);

const PICKUP = /\b(shipper|pick\s*-?\s*up|origin|load\s+at)\b|\bpick\s*#?\s*\d\b|\bPU\s*\d\b/i;
const DELIVERY = /\b(consignee|receiver|delivery|deliver\s+to|destination|drop\s*off|consignment)\b|\bdrop\s*#?\s*\d\b|\bSO\s*\d\b/i;
/** A field name standing alone, with its value beside it. */
const LABEL =
  /^(company|name|address\s*\d?|addr|location|facility|street|city\s*[,/]?\s*(st|state)?\s*[,/]?\s*(zip(\s*code)?)?|ship\s?(to|from)|shipper|consignee|receiver|pick\s*-?\s*up|delivery|deliver\s+to|origin|destination)\s*(name)?\s*[:#]?\s*\d?$/i;
/** A line that starts a stop, which no address runs past. */
const HEADING =
  /^(#?\s*\d+\s*)?(stop\s*#?\s*\d+\s*[-–:]?\s*)?(pick\s*-?\s*up|shipper|origin|load\s+at|deliver(y|\s+to)?|consignee|receiver|destination|drop(\s*off)?)\b[^,]{0,30}$/i;
/** Lines about the appointment or the people, never part of an address. */
const NOT_ADDRESS =
  /\b(date|time|phone|contact|attn|email|fax|appt|appointment|hours|reqs?|instructions?|notes?|weight|miles|commodity|pallets?|pieces)\b|@|\(\d{3}\)|\d{1,2}\/\d{1,2}\/\d{2,4}/i;
const STREET =
  /^\d+[A-Za-z]?\s+\S|\b(suite|ste|unit)\b|\b(street|st|road|rd|avenue|ave|boulevard|blvd|drive|dr|highway|hwy|parkway|pkwy|way|lane|ln|court|ct|circle|cir|pike)\.?,?$/i;
/** Office addresses, not stops. */
const OFFICE = /p\.?\s*o\.?\s*box|\bbill\s*to\b|\battn\b|\bremit\b|\bovernight\b|\bmailing\s+address\b/i;
/** Form wording and sentences that can sit where an address would. */
const FILLER =
  /^(information|comments?|state\s*,?\s*zip|city|zip|unknown|pick\s*ups?|deliver(y|ies)|stops?(\s+type)?|team\s+required|n\/?a)$|[#\/]\s*$|www\.|https?:|^\*|\bplease\b|\bdriver\b/i;
/** Sentence fragments start with a small letter; names and streets do not. */
const usable = (line: string) => line.length > 1 && line.length <= 60 && !/^[a-z]/.test(line) && !FILLER.test(line);
const DATE_AFTER = /\s*\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}\b.*$/i;

const tidy = (text: string) => text.replace(DATE_AFTER, '').replace(/^[\s,|:-]+|[\s,|:(-]+$/g, '');
const sameRow = (a: Segment, b: Segment) => Math.abs(a.y - b.y) < a.h * 0.7;

/** The runs of text above a city line that belong to its address, top first. */
function linesAbove(segments: Segment[], city: Segment): Segment[] {
  const found: Segment[] = [];
  const reach = Math.max(0.024, city.h * 2.4);
  let below = city;
  for (let rows = 0; rows < 4; rows += 1) {
    // The next row up in the same column.
    const next = segments
      .filter((s) => s.y < below.y - city.h * 0.5 && below.y - s.y < reach && Math.abs(s.x - city.x) < 0.025)
      .sort((a, b) => b.y - a.y)[0];
    if (!next) break;
    let value = next;
    if (LABEL.test(next.text.trim())) {
      // A form: the label is in this column and its value beside it.
      const beside = segments
        .filter((s) => s !== next && sameRow(next, s) && s.x > next.x && s.x - next.x < 0.35)
        .sort((a, b) => a.x - b.x)[0];
      if (!beside) break;
      value = beside;
    } else if (HEADING.test(next.text.trim())) break;
    if (isCityLine(value.text) || NOT_ADDRESS.test(value.text)) break;
    found.unshift(value);
    below = next;
  }
  return found;
}

/** The nearest stop heading above (or beside) a city line, and whether it says pickup or delivery. */
function headingOf(segments: Segment[], city: Segment): { kind: Stop['type']; segment: Segment } | undefined {
  const heading = segments
    .filter(
      (s) =>
        s.y <= city.y + 0.002 &&
        city.y - s.y < 0.12 &&
        s.x <= city.x + 0.05 &&
        s.text.length <= 60 &&
        (PICKUP.test(s.text) || DELIVERY.test(s.text))
    )
    // The nearest row up; of headings in the same row, the one over this column.
    .sort((a, b) => (Math.abs(a.y - b.y) < 0.004 ? Math.abs(a.x - city.x) - Math.abs(b.x - city.x) : b.y - a.y))[0];
  if (!heading) return undefined;
  const pickup = PICKUP.exec(heading.text);
  const delivery = DELIVERY.exec(heading.text);
  return { segment: heading, kind: !delivery || (pickup && pickup.index <= delivery.index) ? 'pickup' : 'delivery' };
}

/**
 * The text written beside a stop: the rows from its heading to just under its city line, in its own column and
 * those to its right, up to a second column or the next stop. Rows read left to right.
 */
function textBeside(segments: Segment[], block: Segment[], city: Segment, heading?: Segment): string[] {
  const top = Math.min(heading?.y ?? Infinity, ...block.map((s) => s.y)) - 0.004;
  let bottom = city.y + city.h + 0.032;
  // The next stop's heading ends this one.
  const next = segments
    .filter((s) => s.y > city.y + 0.004 && s.y < bottom && s.x <= city.x + 0.05 && s.text.length <= 60 && (PICKUP.test(s.text) || DELIVERY.test(s.text)))
    .sort((a, b) => a.y - b.y)[0];
  if (next) bottom = Math.min(bottom, next.y - 0.002);
  const left = Math.min(...block.map((s) => s.x)) - 0.02;
  // Another stop's city line to the right starts a second column.
  const column = segments
    .filter((s) => s !== city && isCityLine(s.text) && s.x > city.x + 0.2 && s.y >= top && s.y <= bottom)
    .sort((a, b) => a.x - b.x)[0];
  const right = column ? column.x - 0.02 : 2;
  const around = segments
    .filter((s) => s !== heading && !block.includes(s) && s.y >= top && s.y <= bottom && s.x >= left && s.x < right)
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: Segment[][] = [];
  for (const segment of around) {
    const row = rows.find((r) => Math.abs(r[0].y - segment.y) < segment.h * 0.7);
    if (row) row.push(segment);
    else rows.push([segment]);
  }
  return rows.map((row) => row.sort((a, b) => a.x - b.x).map((s) => s.text).join(' '));
}

/** The appointment and reference numbers among the text beside a stop. */
function appointment(rows: string[]): Pick<Stop, 'date' | 'time' | 'refs'> {
  const dated = rows.find((row) => parseDates(row).length > 0);
  const date = dated ? parseDates(dated)[0] : undefined;
  const time = parseTime(dated ?? '') ?? rows.map(parseTime).find(Boolean) ?? undefined;
  const refs = parseReferences(rows.join(' | '));
  return { date, time, refs: refs.length ? refs : undefined };
}

interface Block extends Pick<Stop, 'date' | 'time' | 'refs'> {
  name?: string;
  address?: string;
  zip: string;
  kind?: Stop['type'];
  segments: Segment[];
}

/** Every place on the pages where a stop's city is written, with what stands around it. */
function blocksFor(stop: Stop, pages: TeachPage[]): Block[] {
  const [city, state] = stop.place.split(/,\s*/);
  if (!city || !state) return [];
  const escaped = city.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const written = new RegExp(`(?<![A-Za-z])${escaped}\\s*,?\\s*${state}\\b\\.?\\s*(\\d{5})?`, 'i');
  const blocks: Block[] = [];
  for (const page of pages) {
    for (const segment of page.segments) {
      const match = written.exec(segment.text);
      if (!match || (stop.zip && match[1] && match[1] !== stop.zip)) continue;
      const above = linesAbove(page.segments, segment);
      // Anything before the city on its own line, less the field name: "1 Main St, Dayton, OH".
      const before = tidy(
        segment.text
          .slice(0, match.index)
          .replace(/^.*\bzip(\s*code)?\b|^.*city\s*\/\s*st[a-z]*/i, '')
          .replace(/^[A-Za-z #/]{0,25}\d?\s*:/, '')
      );
      const inline = before
        .split(/\s*[,|]\s*/)
        .map(tidy)
        .filter((part) => part.length > 1 && !LABEL.test(part) && !NOT_ADDRESS.test(part));
      const around = [...above.map((s) => tidy(s.text)), ...inline];
      if (around.some((line) => OFFICE.test(line))) continue;
      const lines = around.filter(usable);
      const first = lines.findIndex((line) => STREET.test(line));
      // The city written again above its own line is not a facility's name.
      const names = (first < 0 ? lines : lines.slice(0, first)).filter(
        (line) => !STREET.test(line) && line.toLowerCase() !== city.toLowerCase()
      );
      const streets = lines.filter((line) => STREET.test(line));
      const heading = headingOf(page.segments, segment);
      blocks.push({
        name: names[0],
        address: streets.length ? streets.join(', ') : undefined,
        zip: match[1] ?? '',
        kind: heading?.kind,
        segments: [...above, segment],
        ...appointment(textBeside(page.segments, [...above, segment], segment, heading?.segment)),
      });
    }
  }
  return blocks;
}

const score = (block: Block, type: Stop['type']) =>
  (block.name ? 2 : 0) + (block.address ? 3 : 0) + (block.kind === type ? 4 : 0);

/** The blocks that describe a stop: one, or several when the same city holds more than one facility. */
function chosenBlocks(stop: Stop, pages: TeachPage[]): Block[] {
  const mine = blocksFor(stop, pages)
    .filter((b) => !b.kind || b.kind === stop.type)
    .sort((a, b) => score(b, stop.type) - score(a, stop.type));
  // Two street numbers, each under a heading of this kind, are two facilities.
  const facilities = new Map<string, Block>();
  for (const block of mine) {
    const number = block.address?.match(/\d+/)?.[0];
    if (number && block.kind === stop.type && !facilities.has(number)) facilities.set(number, block);
  }
  if (facilities.size > 1) {
    const order = mine.filter((b) => [...facilities.values()].includes(b));
    return order.sort((a, b) => a.segments[0].y - b.segments[0].y);
  }
  return mine.slice(0, 1);
}

/** The stops with their facility name, street and zip filled in from the pages. */
export function describeStops(stops: Stop[], pages: TeachPage[]): Stop[] {
  return stops.flatMap((stop) => {
    const blocks = chosenBlocks(stop, pages);
    if (blocks.length === 0) return [stop];
    return blocks.map((b) => ({ ...stop, zip: stop.zip || b.zip, name: b.name, address: b.address, date: b.date, time: b.time, refs: b.refs }));
  });
}

/** The runs of text that make up these stops, to mark them on the page. */
export const stopSegments = (stops: Stop[], pages: TeachPage[]): Set<Segment> =>
  new Set(stops.flatMap((stop) => chosenBlocks(stop, pages).flatMap((b) => b.segments)));

/** The "City, ST" line under a clicked name or street, so any line of an address can be clicked. */
export function cityLineBelow(segments: Segment[], clicked: Segment): Segment | undefined {
  return segments
    .filter(
      (s) =>
        s.y > clicked.y + clicked.h * 0.5 &&
        s.y - clicked.y < Math.max(0.05, clicked.h * 5) &&
        clicked.x >= s.x - 0.025 &&
        clicked.x <= s.x + s.w &&
        isCityLine(s.text)
    )
    .sort((a, b) => a.y - b.y)[0];
}

// ---- retailers that ask for more paperwork ----

export type Retailer = 'Walmart' | 'Costco' | 'Target';

const WALMART = /wal[\s*-]?mart|\bwm\s?dc\b/i;
const COSTCO = /\bcostco\b/i;

/** The retailer whose facility a stop is, when it is one that needs additional documents. */
export function retailerOf(stop: Stop): Retailer | null {
  const where = `${stop.name ?? ''} ${stop.address ?? ''}`;
  if (WALMART.test(where)) return 'Walmart';
  if (COSTCO.test(where)) return 'Costco';
  // "Target" is also an ordinary word, so only a facility's name counts.
  if (/\btarget\b(?!\s*(date|time|rate|temp|weight))/i.test(stop.name ?? '') || /\btarget\s+(dc|rdc|distribution|stores?)\b/i.test(where)) {
    return 'Target';
  }
  return null;
}

export interface ExtraDocuments {
  /** Stops at one of the retailers. */
  stops: { retailer: Retailer; type: Stop['type'] }[];
  /** A facility of theirs written on the rate con that no stop was tied to. */
  mentioned: Retailer[];
}

/**
 * A facility written as one, such as "WALMART DC 9999" or "Costco Depot". Terms about trailers and stamps name
 * the retailers too, on rate cons that never go to them, so the name alone does not count.
 */
const facility = (retailer: string) =>
  new RegExp(`\\b${retailer}[^.,()]{0,20}?(\\b(dc|rdc|distribution|supercenter|store|depot|wholesale)\\b|#\\s*\\d|\\d{3,})`, 'i');
const FACILITIES = [
  ['Walmart', facility('wal[\\s*-]?mart')],
  ['Costco', facility('costco')],
] as const;

export function extraDocuments(stops: Stop[], lines: string[]): ExtraDocuments {
  const found = stops.flatMap((stop) => {
    const retailer = retailerOf(stop);
    return retailer ? [{ retailer, type: stop.type }] : [];
  });
  const cells = lines.flatMap((line) => line.split('|').map((cell) => cell.trim())).filter((cell) => cell.length <= 50);
  const mentioned = FACILITIES.filter(
    ([retailer, pattern]) => !found.some((f) => f.retailer === retailer) && cells.some((cell) => pattern.test(cell))
  ).map(([retailer]) => retailer);
  return { stops: found, mentioned };
}
