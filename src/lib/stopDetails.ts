/**
 * The rest of a stop's address: the facility name and street written above its "City, ST zip", read from where
 * the text sits on the page. Rate cons stack these in one column, some with a label column to the left.
 */
import type { Stop } from '@/lib/rateCon';
import { readValue, type Segment, type TeachPage } from '@/lib/rateConRules';
import { parseDates, parseReferences, parseTime } from '@/lib/stopTimes';

const STATES =
  'AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|AB|BC|MB|NB|NL|NS|ON|PE|QC|SK';
/** State codes are matched in capitals, so ordinary words such as "in" or "or" are not taken for them. */
const CITY_LINE = new RegExp(`[A-Za-z.]\\s*[,|]\\s*(?:${STATES})\\b|\\b(?:${STATES})\\.?\\s+\\d{5}\\b`);

/** Whether a line ends an address: "City, ST" or "City ST 12345". */
export const isCityLine = (text: string) => CITY_LINE.test(text);

const PICKUP = /\b(shipper|pick\s*-?\s*up|origin|load\s+at)\b|\bpick\s*#?\s*\d\b|\bPU\s*\d\b|(?<![\w,])PU\b(?:\s*#?\d+)?\s*(?:[:|]|-\s|$)/i;
const DELIVERY = /\b(consignee|receiver|delivery|deliver\s+to|destination|drop\s*off|consignment)\b|\bdrop\s*#?\s*\d\b|\bSO\s*\d\b|\bdeliver\s*:|(?<![\w,])DEL\b(?:\s*#?\d+)?\s*(?:[:|]|-\s|$)/i;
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
  const first: Stop['type'] = !delivery || (pickup && pickup.index <= delivery.index) ? 'pickup' : 'delivery';
  // One run naming both ("Pickup | Delivery"): the column on its right half is the second kind named.
  if (pickup && delivery && heading.w > 0 && !isCityLine(heading.text) && city.x >= heading.x + heading.w / 2) {
    return { segment: heading, kind: first === 'pickup' ? 'delivery' : 'pickup' };
  }
  return { segment: heading, kind: first };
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
  /** The "City, ST" run, and which of the given pages it is on. */
  city: Segment;
  page: number;
}

/** The facility's name and street among the lines around a city; null when they are an office's. */
function facilityOf(around: string[], city: string): { name?: string; address?: string } | null {
  if (around.some((line) => OFFICE.test(line))) return null;
  const lines = around.filter(usable);
  const first = lines.findIndex((line) => STREET.test(line));
  // The city written again above its own line is not a facility's name.
  const names = (first < 0 ? lines : lines.slice(0, first)).filter(
    (line) => !STREET.test(line) && line.toLowerCase() !== city.toLowerCase()
  );
  const streets = lines.filter((line) => STREET.test(line));
  return { name: names[0], address: streets.length ? streets.join(', ') : undefined };
}

/** A box on a page, as fractions of the page from its top-left corner. */
export interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The runs of text lying at least half inside an area. */
export function segmentsInArea(segments: Segment[], area: Area): Segment[] {
  return segments.filter((s) => {
    const width = Math.min(s.x + s.w, area.x + area.w) - Math.max(s.x, area.x);
    const height = Math.min(s.y + s.h, area.y + area.h) - Math.max(s.y, area.y);
    return s.w > 0 && s.h > 0 && width > 0 && height > 0 && (width * height) / (s.w * s.h) >= 0.5;
  });
}

/** Text runs as rows of text, top to bottom, each read left to right. */
export function rowsOf(segments: Segment[]): string[] {
  const rows: Segment[][] = [];
  for (const segment of [...segments].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.find((r) => Math.abs(r[0].y - segment.y) < segment.h * 0.7);
    if (row) row.push(segment);
    else rows.push([segment]);
  }
  return rows.map((row) => row.sort((a, b) => a.x - b.x).map((s) => s.text).join(' '));
}

/**
 * The stops written in a marked area, whatever heading words are or are not near them: every city line in it
 * is one stop of the given kind, with the facility and street written above it in the area, and the date,
 * time and reference numbers from the rest of the text.
 */
export function stopsInArea(segments: Segment[], area: Area, type: Stop['type']): { stop: Stop; city: Segment }[] {
  const inside = segmentsInArea(segments, area);
  const cities = inside.filter((s) => isCityLine(s.text)).sort((a, b) => a.y - b.y || a.x - b.x);
  const used = new Set<Segment>(cities);
  const made = cities.flatMap((city) => {
    const found = readValue(type, city.text);
    if (!found) return [];
    const above = linesAbove(inside, city);
    above.forEach((s) => used.add(s));
    const before = tidy(city.text.slice(0, found.at).replace(/^.*\bzip(\s*code)?\b|^.*city\s*\/\s*st[a-z]*/i, '').replace(/^[A-Za-z #/]{0,25}\d?\s*:/, ''));
    const inline = before
      .split(/\s*[,|]\s*/)
      .map(tidy)
      .filter((part) => part.length > 1 && !LABEL.test(part) && !NOT_ADDRESS.test(part));
    const facility = facilityOf([...above.map((s) => tidy(s.text)), ...inline], found.value.split(/,\s*/)[0]) ?? {};
    const [, place, zip] = /^(.*?, [A-Z]{2})(?: (\d{5}))?$/.exec(found.value) ?? [];
    return [{ city, stop: { type, place: place ?? found.value, zip: zip ?? '', ...facility } as Stop }];
  });
  // What is left (dates, times, references) belongs to the nearest stop.
  const rest = inside.filter((s) => !used.has(s));
  return made.map((m) => {
    const mine = rest.filter((s) => {
      const near = (c: Segment) => Math.abs(s.x - c.x) * 0.5 + Math.abs(s.y - c.y);
      return made.every((o) => near(m.city) <= near(o.city));
    });
    return { ...m, stop: { ...m.stop, ...appointment(rowsOf(mine).filter((row) => !HEADING.test(row.trim()))) } };
  });
}

/** Every place on the pages where a stop's city is written, with what stands around it. */
function blocksFor(stop: Stop, pages: TeachPage[]): Block[] {
  const [city, state] = stop.place.split(/,\s*/);
  if (!city || !state) return [];
  const escaped = city.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const written = new RegExp(`(?<![A-Za-z])${escaped}\\s*,?\\s*${state}\\b\\.?\\s*(\\d{5})?`, 'i');
  const blocks: Block[] = [];
  for (const [pageIndex, page] of pages.entries()) {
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
      const facility = facilityOf(around, city);
      if (!facility) continue;
      const heading = headingOf(page.segments, segment);
      blocks.push({
        ...facility,
        zip: match[1] ?? '',
        kind: heading?.kind,
        segments: [...above, segment],
        city: segment,
        page: pageIndex,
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

const otherKind = (type: Stop['type']): Stop['type'] => (type === 'pickup' ? 'delivery' : 'pickup');
const sameStop = (a: Stop, b: Stop) =>
  a.type === b.type && a.place === b.place && (a.name ?? '') === (b.name ?? '') && (a.address ?? '') === (b.address ?? '');

/**
 * The stops with their facility name, street and zip filled in from the pages. A stop whose own heading on the
 * page says the other kind (two columns under one "Pickup | Delivery" row, say) is made that kind. Stops of the
 * `fixed` kinds, which a person taught, are never changed or given to.
 */
export function describeStops(stops: Stop[], pages: TeachPage[], fixed: Stop['type'][] = []): Stop[] {
  const made: { stop: Stop; flipped: boolean }[] = [];
  for (const stop of stops) {
    let kept = stop;
    let flipped = false;
    let blocks = chosenBlocks(stop, pages);
    if (blocks.length === 0 && !fixed.includes(stop.type)) {
      const opposite: Stop = { ...stop, type: otherKind(stop.type) };
      const there = chosenBlocks(opposite, pages);
      if (there.length > 0) {
        if (!fixed.includes(opposite.type)) {
          kept = opposite;
          blocks = there;
          flipped = true;
        } else if (stops.some((s) => s.type === opposite.type && s.place === stop.place)) {
          // Already a taught stop of the other kind: this one is the same place read the wrong way round.
          continue;
        }
      }
    }
    if (blocks.length === 0) {
      // A kind that was taught keeps its stops even where the heading above says otherwise: the writing is still theirs.
      const [any] = blocksFor(kept, pages).sort((a, b) => score(b, kept.type) - score(a, kept.type));
      if (any) blocks = [any];
    }
    if (blocks.length === 0) made.push({ stop: kept, flipped });
    else {
      for (const b of blocks) {
        made.push({
          stop: { ...kept, zip: kept.zip || b.zip, name: b.name, address: b.address, date: b.date, time: b.time, refs: b.refs },
          flipped,
        });
      }
    }
  }
  if (!made.some((m) => m.flipped)) return made.map((m) => m.stop);
  // A stop made the other kind may already be there from another reading of the same address.
  const kept = made.filter((m, i) => !m.flipped || !made.some((o, j) => j !== i && (!o.flipped || j < i) && sameStop(o.stop, m.stop)));
  return kept.map((m) => m.stop).sort((a, b) => Number(a.type === 'delivery') - Number(b.type === 'delivery'));
}

/**
 * Where a stop's "City, ST" line is written, and on which of the pages, whatever kind the heading above it
 * says. Undefined when it is not on the pages.
 */
export function stopCityLine(stop: Stop, pages: TeachPage[]): { segment: Segment; page: number } | undefined {
  const [best] = blocksFor(stop, pages).sort((a, b) => score(b, stop.type) - score(a, stop.type));
  return best ? { segment: best.city, page: best.page } : undefined;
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
