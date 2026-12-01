import { describe, expect, it } from 'vitest';
import type { Stop } from '@/lib/rateCon';
import type { Segment, TeachPage } from '@/lib/rateConRules';
import { cityLineBelow, describeStops, extraDocuments, isCityLine, retailerOf, stopSegments } from '@/lib/stopDetails';

// Made-up facilities, laid out the ways real rate confirmations write their stops.
const at = (text: string, x: number, y: number, w = 0.25): Segment => ({ text, x, y, w, h: 0.01 });
const sheet = (...segments: Segment[]): TeachPage => ({ position: 2, segments });
const stop = (type: Stop['type'], place: string, zip = ''): Stop => ({ type, place, zip });

describe('stop details', () => {
  it('reads a stacked block under its heading', () => {
    const page = sheet(
      at('Stop 1 - Pick Up', 0.06, 0.45),
      at('NORTH MILL SUPPLY', 0.05, 0.47),
      at('800 SAMPLE DRIVE,', 0.05, 0.484),
      at('Dayton, OH 45402', 0.05, 0.498)
    );
    expect(describeStops([stop('pickup', 'Dayton, OH', '45402')], [page])).toEqual([
      { type: 'pickup', place: 'Dayton, OH', zip: '45402', name: 'NORTH MILL SUPPLY', address: '800 SAMPLE DRIVE' },
    ]);
  });

  it('reads a value column beside labels, and leaves dates out', () => {
    const page = sheet(
      at('SHIPPER#1:', 0.11, 0.6, 0.1),
      at('Sample Beverage Company', 0.23, 0.6),
      at('Pick Up Date:', 0.52, 0.6, 0.1),
      at('Address:', 0.11, 0.614, 0.07),
      at('25 Orchard Rd', 0.23, 0.614),
      at('FAIRVIEW, OH 45000', 0.23, 0.628)
    );
    expect(describeStops([stop('pickup', 'Fairview, OH')], [page])[0]).toMatchObject({
      name: 'Sample Beverage Company',
      address: '25 Orchard Rd',
      zip: '45000',
    });
  });

  it('reads a form whose city line starts with its label', () => {
    const page = sheet(
      at('Delivery', 0.06, 0.556, 0.08),
      at('Company', 0.06, 0.575, 0.07),
      at('WALMART DC 9999', 0.16, 0.575),
      at('Address', 0.06, 0.59, 0.07),
      at('10 SAMPLE PARKWAY', 0.16, 0.59),
      at('City, State, Zip MILL CREEK, NC 28000', 0.06, 0.605, 0.4)
    );
    const [read] = describeStops([stop('delivery', 'Mill Creek, NC', '28000')], [page]);
    expect(read).toMatchObject({ name: 'WALMART DC 9999', address: '10 SAMPLE PARKWAY' });
    expect(retailerOf(read)).toBe('Walmart');
    expect(stopSegments([read], [page]).size).toBe(3);
  });

  it('prefers the detailed block over a summary line, and reads an address written on one line', () => {
    const page = sheet(
      at('Origin', 0.06, 0.2),
      at('Reno, NV', 0.06, 0.214),
      at('Consignee', 0.06, 0.5),
      at('Delivery: Costco Depot, 500 Dock Road, Boise, ID 83642', 0.06, 0.52, 0.6),
      at('Shipper', 0.06, 0.3),
      at('Sample Plant', 0.06, 0.314),
      at('9 B Street', 0.06, 0.328),
      at('Reno, NV 89501', 0.06, 0.342)
    );
    const stops = describeStops([stop('pickup', 'Reno, NV'), stop('delivery', 'Boise, ID', '83642')], [page]);
    expect(stops[0]).toMatchObject({ name: 'Sample Plant', address: '9 B Street', zip: '89501' });
    expect(stops[1]).toMatchObject({ name: 'Costco Depot', address: '500 Dock Road' });
  });

  it('keeps two facilities in one city apart', () => {
    const drop = (n: number, y: number, name: string, street: string) => [
      at(`Stop ${n} - Delivery`, 0.06, y),
      at(name, 0.06, y + 0.015),
      at(street, 0.06, y + 0.029),
      at('Reno, NV 89501', 0.06, y + 0.043),
    ];
    const page = sheet(...drop(2, 0.2, 'First Dock', '100 A Street'), ...drop(3, 0.5, 'Second Dock', '200 B Street'));
    expect(describeStops([stop('delivery', 'Reno, NV', '89501')], [page]).map((s) => s.name)).toEqual([
      'First Dock',
      'Second Dock',
    ]);
  });

  it('leaves a stop as it was when nothing surrounds it, and skips office addresses', () => {
    const page = sheet(at('P.O. Box 8', 0.04, 0.05), at('Reno, NV 89501', 0.04, 0.064));
    const plain = stop('delivery', 'Reno, NV', '89501');
    expect(describeStops([plain], [page])).toEqual([plain]);
  });

  it('leaves out form wording, dates and instructions', () => {
    const page = sheet(
      at('Consignee', 0.06, 0.2),
      at('N & S (', 0.06, 0.214),
      at('25 Dock Avenue Nov 24, 2026', 0.06, 0.228),
      at('Please call the driver', 0.06, 0.242),
      at('Reno, NV 89501', 0.06, 0.256)
    );
    expect(describeStops([stop('delivery', 'Reno, NV')], [page])[0]).toMatchObject({
      name: 'N & S',
      address: '25 Dock Avenue',
    });
  });

  it('reads the appointment and references written beside a stop', () => {
    const page = sheet(
      at('SHIPPER#1:', 0.11, 0.6, 0.1),
      at('Sample Beverage Company', 0.23, 0.6),
      at('Pick Up Date:', 0.52, 0.6, 0.1),
      at('11/29/2026', 0.65, 0.6, 0.1),
      at('Address:', 0.11, 0.614, 0.07),
      at('25 Orchard Rd', 0.23, 0.614),
      at('PO # 69089326', 0.52, 0.614, 0.2),
      at('FAIRVIEW, OH 45000', 0.23, 0.628),
      at('Pick Up Time:', 0.52, 0.628, 0.1),
      at('02:30 - 18:00', 0.65, 0.628, 0.1),
      at('RECEIVER#1:', 0.11, 0.7, 0.1),
      at('Other Plant', 0.23, 0.7),
      at('Delivery Date:', 0.52, 0.7, 0.1),
      at('11/30/2026', 0.65, 0.7, 0.1),
      at('1 Dock Way', 0.23, 0.714),
      at('Reno, NV 89501', 0.23, 0.728)
    );
    const [pickup, delivery] = describeStops([stop('pickup', 'Fairview, OH'), stop('delivery', 'Reno, NV')], [page]);
    expect(pickup).toMatchObject({ date: '2026-11-29', time: '02:30 - 18:00', refs: [{ label: 'PO', value: '69089326' }] });
    // The next stop's date does not run back into this one.
    expect(delivery).toMatchObject({ date: '2026-11-30', refs: undefined });
  });

  it('keeps two columns apart', () => {
    const page = sheet(
      at('Shipper', 0.07, 0.3, 0.1),
      at('Left Plant', 0.07, 0.314),
      at('Dayton, OH 45402', 0.07, 0.328),
      at('11/20/2026 - 8:00 AM', 0.07, 0.342, 0.3),
      at('Consignee', 0.55, 0.3, 0.1),
      at('Right Dock', 0.55, 0.314),
      at('Reno, NV 89501', 0.55, 0.328),
      at('11/22/2026 - 2:00 PM', 0.55, 0.342, 0.3)
    );
    const [pickup, delivery] = describeStops([stop('pickup', 'Dayton, OH'), stop('delivery', 'Reno, NV')], [page]);
    expect(pickup).toMatchObject({ date: '2026-11-20', time: '8:00 AM' });
    expect(delivery).toMatchObject({ date: '2026-11-22', time: '2:00 PM' });
  });

  it('finds the city line under a clicked name', () => {
    const name = at('WALMART DC 9999', 0.16, 0.575);
    const city = at('City, State, Zip MILL CREEK, NC 28000', 0.06, 0.605, 0.4);
    expect(cityLineBelow([name, at('10 SAMPLE PARKWAY', 0.16, 0.59), city], name)).toBe(city);
    expect(isCityLine('WALMART DC 9999')).toBe(false);
  });
});

describe('additional documents', () => {
  const named = (name: string) => ({ ...stop('delivery', 'Reno, NV'), name });

  it('knows the three retailers, however they are written', () => {
    expect(retailerOf(named('Wal-Mart Distribution 12'))).toBe('Walmart');
    expect(retailerOf(named('COSTCO WHOLESALE #5'))).toBe('Costco');
    expect(retailerOf(named('Target DC T-0555'))).toBe('Target');
    expect(retailerOf(named('Sample Foods'))).toBeNull();
    expect(retailerOf(named('Target Date Required'))).toBeNull();
  });

  it('lists retailer stops, and a facility not tied to a stop', () => {
    expect(extraDocuments([named('Costco Depot')], ['Company | WALMART DC 9999 | 07:15', 'target temp 34'])).toEqual({
      stops: [{ retailer: 'Costco', type: 'delivery' }],
      mentioned: ['Walmart'],
    });
  });

  it('is not set off by terms that name the retailers', () => {
    const terms = [
      'Retailer branded trailers (Walmart, Amazon, Target, Costco, etc.) are not permitted',
      'Get every page signed (excluding Costco and some Wal-Mart deliveries)',
      'shipments delivering to a Walmart or Walmart owned facilities.',
      'WALMART/SAMS DELS W/OUT STAMP ON POD',
    ];
    expect(extraDocuments([], terms)).toEqual({ stops: [], mentioned: [] });
  });
});
