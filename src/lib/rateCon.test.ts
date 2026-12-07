import { describe, expect, it } from 'vitest';
import { itemsToLines } from '@/lib/pdfText';
import { companyMentioned, extractRateCon, isDeliveryPaper, rateConPages, sameCompany, valuePages, type PdfPage } from '@/lib/rateCon';

// Made-up companies and figures, laid out the way real rate confirmations are.
const page = (n: number, text: string, file = 'doc.pdf'): PdfPage => ({ file, page: n, lines: text.split('\n') });

/** The first page of an invoice's documents is always the invoice. */
const invoice = page(1, 'Invoice #77\nBill To: Acme Brokerage LLC\nTotal $9,999.00\nRate confirmation attached', '0_invoice.pdf');
const read = (...pages: PdfPage[]) => extractRateCon([invoice, ...pages], 'Blue Road Transport LLC')!;

const rateCon = page(
  2,
  `Acme Brokerage LLC
P.O. Box 9, Springfield, IL 62701
Carrier Rate Confirmation
Carrier: 12345 Blue Road Transport LLC | Contact: Sam
Cargo Value | $100,000.00
Total Weight: | 20,000 Lb
Shipper
Warehouse One
Dayton, OH 45402
Consignee
500 Dock Road
Reno, NV 89501
Rate Details
LineHaul | $1,200.00
Total | $1,250.00
Send paperwork to pay@acmebrokerage.com, copy driver@gmail.com`
);

describe('rate confirmation', () => {
  it('skips the invoice and reads the fields', () => {
    const result = read(rateCon);
    expect(result.pages).toEqual([{ file: 'doc.pdf', page: 2, position: 1, number: 2 }]);
    expect(result.amount).toBe(1250);
    expect(result.carrier).toBe('Blue Road Transport LLC');
    expect(result.broker).toBe('Acme Brokerage LLC');
    expect(result.stops).toEqual([
      { type: 'pickup', place: 'Dayton, OH', zip: '45402' },
      { type: 'delivery', place: 'Reno, NV', zip: '89501' },
    ]);
    expect(result.domains).toEqual([
      { domain: 'acmebrokerage.com', free: false, carrier: false },
      { domain: 'gmail.com', free: true, carrier: false },
    ]);
  });

  it('keeps a city whose name ends in "City", and drops a label before one', () => {
    const stops = page(
      2,
      // The first four lines are the letterhead, whose addresses are not stops.
      'Acme Brokerage LLC\nRate Confirmation\nCarrier: A\nStops\nShipper\nOklahoma City, OK 73102\nConsignee\nCity Salt Lake City, UT 84101'
    );
    expect(read(stops).stops.map((s) => s.place)).toEqual(['Oklahoma City, OK', 'Salt Lake City, UT']);
  });

  it('counts every readable page after the first, whatever it is headed', () => {
    const plain = page(3, 'Stop notes without any title');
    const picture = page(4, '');
    expect(rateConPages([invoice, rateCon, plain, picture])).toEqual([rateCon, plain]);
  });

  it('is null when nothing after the first page has text', () => {
    expect(extractRateCon([invoice], 'X')).toBeNull();
    expect(extractRateCon([invoice, page(2, '')], 'X')).toBeNull();
  });

  it('counts receipts and delivery papers as rate con, but reads them last', () => {
    const receipt = page(1, 'Lumper Receipt\nTotal Cost $90.00', 'r.pdf');
    const untitled = page(1, 'Agreed terms\nTotal: $700.00', 'u.pdf');
    expect(valuePages([invoice, receipt, untitled])).toEqual([untitled, receipt]);
    // The receipt's wording ranks higher, yet the other page is read first.
    expect(read(receipt, untitled).amount).toBe(700);
    expect(read(receipt).amount).toBe(90);
  });

  it('keeps a second page whose terms mention receipt of the invoice', () => {
    const terms = page(
      3,
      'Facility Notes:\nCost Type | Total Cost\nLinehaul | $1,250.00\nAcme pays the agreed rate five days a week upon receipt of invoice and POD.\nSend invoices to ap@acmebrokerage.com'
    );
    expect(valuePages([invoice, rateCon, terms])).toEqual([rateCon, terms]);
  });

  it('reads a titled page before others', () => {
    const other = page(1, 'Total Cost: $5.00', 'a.pdf');
    expect(read(other, rateCon).amount).toBe(1250);
  });

  it('never takes cargo value, penalties or amounts paid as the rate', () => {
    const terms = page(
      2,
      'Load Confirmation\nCarrier must call\nCargo Value | $100,000.00\nTotal penalty $300.00 per violation\nTotal Payments | $90.00'
    );
    expect(read(terms).amount).toBeNull();
  });

  it.each([
    ['Total USD | $1,800.00', 1800],
    ['Total Rate: $1,400.00 USD', 1400],
    ['Total Cost | USD 820.00', 820],
    ['Total Agreed to Charges | $2,000.00', 2000],
    ['Amount to invoice Acme: $4,000.00', 4000],
    ['Total: | $2,640.25', 2640.25],
  ])('reads "%s"', (line, amount) => {
    expect(read(page(2, `Rate Confirmation\nCarrier: A\nStop fee $5\n${line}`)).amount).toBe(amount);
  });

  it('takes the lone figure under a charges table as the total, not a row', () => {
    const table = page(
      2,
      'Rate Confirmation\nCarrier: A\nRate Details\nDescription | Type | Units | Method | Rate | Total\nLine Haul | Flat | 1.00 | Flat | $2,000.00 | $2,000.00\nFuel Surcharge | PerMile | 900.00 | PerMile | $0.50 | $450.00\n$2,450.00'
    );
    expect(read(table).amount).toBe(2450);
  });

  it.each([
    ['LOAD #: 5551234 | Email: a@b.com', '5551234'],
    ['Acme Load #: T00123456', 'T00123456'],
    ['Acme Order | 20000001 | Carrier', '20000001'],
    ['Acme PO # 4000123', '4000123'],
    ['Route # 9000000017 | Equipment: Van', '9000000017'],
  ])('reads the load number in "%s"', (line, load) => {
    expect(read(page(2, `Rate Confirmation\nCarrier: A\nDate: 11/23/2026\n${line}`)).load).toBe(load);
  });

  it('reads a document split into one file per page in order', () => {
    const first = page(1, 'Invoice #5\nBill To: Acme', 'load_9_1.pdf');
    const second = page(1, 'Total Rate: $750.00', 'load_9_2.pdf');
    const tenth = page(1, 'Terms', 'load_9_10.pdf');
    const result = extractRateCon([tenth, second, first], 'X')!;
    expect(result.pages.map((p) => [p.file, p.number])).toEqual([
      ['load_9_2.pdf', 2],
      ['load_9_10.pdf', 3],
    ]);
    expect(result.amount).toBe(750);
  });
});

describe('stop headings', () => {
  const lines = (...rest: string[]) =>
    page(2, ['Acme Brokerage LLC', 'Carrier Rate Confirmation', 'Carrier: Blue Road Transport LLC', 'Total $1,000.00', ...rest].join('\n'));
  const kinds = (...rest: string[]) => read(lines(...rest)).stops.map((s) => `${s.type} ${s.place}`);

  it('knows PU, DEL, Pickup: and Deliver:', () => {
    expect(kinds('PU:', 'Dayton, OH 45402', 'DEL:', 'Reno, NV 89501')).toEqual(['pickup Dayton, OH', 'delivery Reno, NV']);
    expect(kinds('PU 1 | Dayton, OH 45402', 'DEL 1 | Reno, NV 89501')).toEqual(['pickup Dayton, OH', 'delivery Reno, NV']);
    expect(kinds('Pickup: Dayton, OH 45402', 'Deliver: Reno, NV 89501')).toEqual(['pickup Dayton, OH', 'delivery Reno, NV']);
    expect(kinds('SO 5', 'Reno, NV 89501')).toEqual(['delivery Reno, NV']);
  });

  it('reads a city set apart from its state by a wide gap', () => {
    expect(kinds('PU 1', 'Name: SRS Building', 'HUMBLE | TX | 77338', 'SO 2', 'SAN DIEGO | CA 92121')).toEqual([
      'pickup Humble, TX',
      'delivery San Diego, CA',
    ]);
  });

  it('does not take the word "Del" in a city for a heading', () => {
    expect(kinds('Shipper', 'Del Rio, TX 78840')).toEqual(['pickup Del Rio, TX']);
  });
});

describe('company names', () => {
  it('matches different spellings of one company only', () => {
    expect(sameCompany('BLUE ROAD TRANSPORT LLC', 'Blue Road Transport, Inc.')).toBe(true);
    expect(sameCompany('QX Trans LLC dba Acme Logistics', 'ACME LOGISTICS')).toBe(true);
    expect(sameCompany('Blue Road Transport', 'Red Hill Transport')).toBe(false);
  });

  it('finds a company in the text or in a business email domain', () => {
    expect(companyMentioned('ACME BROKERAGE LLC', [rateCon], [])).toBe(true);
    expect(companyMentioned('Zephyr Freight', [page(1, 'x')], [{ domain: 'zephyrfreight.com', free: false, carrier: false }])).toBe(true);
    expect(companyMentioned('Zephyr Freight', [rateCon], [])).toBe(false);
  });
});

describe('itemsToLines', () => {
  it('orders pieces into lines and marks wide gaps', () => {
    const at = (str: string, x: number, y: number, width = str.length * 5) => ({ str, width, transform: [1, 0, 0, 1, x, y] });
    expect(itemsToLines([at('World', 40, 700), at('Hello', 10, 701), at('$5', 200, 700), at('Top', 10, 750)])).toEqual([
      'Top',
      'Hello World | $5',
    ]);
  });
});

describe('a load number that opens with a digit and letters', () => {
  it('is read from its label, as in J.B. Hunt\'s 8KF9413', () => {
    const jb = page(2, 'Load Confirmation\nLoad Number: 8KF9413\nCarrier: 12345 Blue Road Transport LLC\nPickup\nDayton, OH 45402\nDelivery\nReno, NV 89501\nTotal | $2,200.00');
    expect(read(jb).load).toBe('8KF9413');
  });
});

import { balanceStops } from '@/lib/rateCon';
describe('balanceStops', () => {
  const s = (type: 'pickup' | 'delivery', place: string) => ({ type, place, zip: '' });
  it('turns the first of only deliveries into the pickup', () => {
    expect(balanceStops([s('delivery', 'A, OH'), s('delivery', 'B, TX')]).map((x) => x.type)).toEqual(['pickup', 'delivery']);
  });
  it('turns the last of only pickups into the delivery', () => {
    expect(balanceStops([s('pickup', 'A, OH'), s('pickup', 'B, TX')]).map((x) => x.type)).toEqual(['pickup', 'delivery']);
  });
  it('leaves a mixed list alone', () => {
    expect(balanceStops([s('pickup', 'A, OH'), s('delivery', 'B, TX'), s('delivery', 'C, TX')]).map((x) => x.type)).toEqual(['pickup', 'delivery', 'delivery']);
  });
});

describe('stops without headings', () => {
  const pg = (lines: string[], file = 'doc.pdf') => page(2, lines.join('\n'), file);
  it('takes the first place as pickup and the last as delivery, skipping the carrier and billing', () => {
    const rc = pg([
      'Acme Brokerage LLC | 12 Main St, Chicago, IL 60601',
      'Rate Confirmation',
      'Order 55 for Blue Road',
      'Please follow the terms',
      'Thank you for hauling',
      'Dayton, OH 45402 on 01/02',
      'Dallas, TX 75201 on 01/04',
      'Remit payment to',
      'Tulsa, OK 74103',
    ]);
    const stops = extractRateCon([invoice, rc], 'Blue Road Transport LLC')?.stops ?? [];
    expect(stops.map((s) => `${s.type} ${s.place}`)).toEqual(['pickup Dayton, OH', 'delivery Dallas, TX']);
  });
  it('does not take places from a bill of lading', () => {
    const bol = pg(['Seal Number: 123', 'Shipper Signature Date: 01/02', 'Dayton, OH 45402', 'Dallas, TX 75201']);
    expect(isDeliveryPaper(bol.lines)).toBe(true);
    expect(extractRateCon([invoice, bol], 'Blue Road Transport LLC')?.stops ?? []).toEqual([]);
  });
});

describe('stops on a rate con with carrier and billing addresses', () => {
  it('keeps the carrier, billing and ship-to addresses out of the pickups', () => {
    const rc = page(
      2,
      [
        'Acme Brokerage LLC | Rate Confirmation',
        'Order 4411',
        'Carrier: Kanone LLC',
        '1420 Renaissance Dr Ste 306',
        'Park Ridge, IL 60068',
        'PU 1 Amylu Foods',
        '1400 W 44th St',
        'Chicago, IL 60609',
        'FREIGHT BILL ADDRESS',
        '9066 State Highway W',
        'Cassville, MO 65625',
        'SHIP TO: 8541 Poulty Direct',
        '3016 Grand Ave',
        'Fort Smith, AR 72901',
      ].join('\n')
    );
    const stops = extractRateCon([invoice, rc], 'Kanone LLC')?.stops ?? [];
    expect(stops.map((s) => `${s.type} ${s.place}`)).toEqual(['pickup Chicago, IL', 'delivery Fort Smith, AR']);
  });
});

import { tidyStops } from '@/lib/rateCon';
describe('tidyStops', () => {
  const s = (type: 'pickup' | 'delivery', place: string) => ({ type, place, zip: '' });
  it('keeps a place as one stop and drops a cut-off copy of a city', () => {
    const out = tidyStops([s('pickup', 'Minooka, IL'), s('pickup', 'Nooka, IL'), s('delivery', 'Minooka, IL'), s('delivery', 'Norfolk, VA')]);
    expect(out.map((x) => `${x.type} ${x.place}`)).toEqual(['pickup Minooka, IL', 'delivery Norfolk, VA']);
  });
  it('keeps cities that merely end the same way after a space', () => {
    expect(tidyStops([s('pickup', 'Salt Lake City, UT'), s('delivery', 'Lake City, UT')])).toHaveLength(2);
  });
});

describe('a stops table with PU and SO rows', () => {
  it('reads the PU row as the pickup and every SO row as a delivery', () => {
    const rc = page(
      2,
      [
        'RXO | Carrier Rate Confirmation',
        'Order 24780299',
        'Carrier: Runforest Inc',
        'Type | Scheduled Arrival | Name and Address',
        'PU | Arrival 11/27/26 | US COLD STORAGE MINOOKA 601 TWIN RAIL DR Minooka, IL 60447',
        'SO | Arrival 11/29/26 | WALMART DC 7016 10695 JAMES MADISON HWY Gordonsville, VA 22942',
        'SO | Arrival 11/30/26 | VIRGINIA HERITAGE FOODS 9975 LICKINGHOLE RD Ashland, VA 23005',
        'SO | Arrival 11/30/26 | MDV 1133 KINGWOOD AVE Norfolk, VA 23502',
      ].join('\n')
    );
    const stops = extractRateCon([invoice, rc], 'Runforest Inc')?.stops ?? [];
    expect(stops.map((x) => `${x.type} ${x.place}`)).toEqual([
      'pickup Minooka, IL',
      'delivery Gordonsville, VA',
      'delivery Ashland, VA',
      'delivery Norfolk, VA',
    ]);
  });
});

import { isRateConComplete } from '@/lib/rateCon';
describe('isRateConComplete', () => {
  it('is complete when rate, load and both stops were read', () => {
    const rc = page(2, 'Acme Brokerage LLC\nRate Confirmation\nCarrier: Blue Road Transport LLC\nLoad #: 5566778\nPickup: Dayton, OH 45402\nDelivery: Dallas, TX 75201\nTotal Rate: $1,000.00');
    expect(isRateConComplete([invoice, rc])).toBe(true);
  });
  it('is not complete when only pictures follow the invoice', () => {
    expect(isRateConComplete([invoice, page(2, '')])).toBe(false);
  });
});

describe('telling a bill of lading from a rate confirmation', () => {
  const bol = page(2, ['BILL OF LADING', 'Shipper: Acme Foods', 'Consignee: Store 12', 'Seal number 4455', 'No. of pieces 20  Weight 12000', 'Freight charges prepaid', 'Contact: dock@acmefoods.com'].join('\n'), 'BOL.pdf');
  const rc = page(3, ['Carrier Rate Confirmation', 'Broker: Fast Freight Brokers', 'Carrier: Blue Road Transport LLC MC# 123456', 'Total rate $1,500.00', 'Pickup: Dallas TX', 'Delivery: Miami FL', 'Contact: dispatch@fastfreightbrokers.com'].join('\n'), 'RC.pdf');
  it('names each page by its wording', async () => {
    const { scanKind } = await import('@/lib/rateCon');
    expect(scanKind(bol)).toBe('BOL');
    expect(scanKind(rc)).toBe('RC');
  });
  it('does not take a rate confirmation that mentions the BOL for one', async () => {
    const { scanKind } = await import('@/lib/rateCon');
    const mention = page(3, ['Rate Confirmation', 'Total rate $900.00', 'Driver must bring the BOL signed to the receiver', 'Broker and carrier agree to the terms'].join('\n'), 'LoadConfirmation.pdf');
    expect(scanKind(mention)).toBe('RC');
  });
  it('reads the rate confirmation first when the BOL comes before it', () => {
    const pages = valuePages([invoice, bol, rc]);
    expect(pages).toEqual([rc]);
    const read1 = extractRateCon([invoice, bol, rc], 'Blue Road Transport LLC')!;
    expect(read1.domains.map((d) => d.domain)).toEqual(['fastfreightbrokers.com']);
    expect(read1.amount).toBe(1500);
  });
});
