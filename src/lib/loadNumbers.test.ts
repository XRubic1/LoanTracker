import { describe, expect, it } from 'vitest';
import { judgeLoad, summariseLoads, trustedShapes } from '@/lib/loadNumbers';
import type { BrokerFact } from '@/lib/brokerKnowledge';

const fact = (brokerKey: string, brokerName: string, value: string): BrokerFact => ({ brokerKey, brokerName, kind: 'load_format', value, status: 'confirmed', invoices: 9, batches: 3, example: null, reviewedBy: null });

describe('summariseLoads', () => {
  it('counts shapes and keeps only the usual ones', () => {
    const s = summariseLoads(['1763099', '1763100', '1763101', '1763102', '12345-67899', '123']);
    expect(s[0]).toMatchObject({ shape: '#######', count: 4 });
    expect(trustedShapes(s).map((x) => x.shape)).toEqual(['#######']);
  });
});

describe('judgeLoad', () => {
  const facts = [fact('ryder', 'RYDER INTEGRATED', '#######'), fact('cardinal', 'CARDINAL', '#####-#####')];
  it('fits the broker\'s own shape', () => expect(judgeLoad('1763099', 'ryder', facts).status).toBe('fits'));
  it('names the broker whose shape it fits instead', () => {
    expect(judgeLoad('12345-67899', 'ryder', facts)).toMatchObject({ status: 'other', others: ['CARDINAL'] });
  });
  it('is a misfit when nobody\'s shape fits and unknown without shapes', () => {
    expect(judgeLoad('AB-1', 'ryder', facts).status).toBe('misfit');
    expect(judgeLoad('1763099', 'nobody', facts).status).toBe('unknown');
  });
});

import { loadApprovals } from '@/lib/loadNumbers';
describe('loadApprovals', () => {
  const cand = (brokerKey: string, value: string, invoices: number, status: BrokerFact['status'] = 'candidate'): BrokerFact => ({ ...fact(brokerKey, brokerKey.toUpperCase(), value), status, invoices });
  it('confirms a common candidate and leaves stray, decided and rejected ones', () => {
    const facts = [cand('a', '#######', 20), cand('a', '#####-#####', 3), cand('a', 'X######', 9, 'rejected'), cand('b', '#######', 9, 'confirmed')];
    expect(loadApprovals(facts, new Set(['a', 'b'])).map((x) => `${x.brokerKey}:${x.value}`)).toEqual(['a:#######']);
  });
});

import { candidateLoads } from '@/lib/loadNumbers';
describe('a load number the reader missed', () => {
  const facts = [fact('cardinal', 'CARDINAL', '#####-#####'), fact('chr', 'C.H. ROBINSON', '#########')];
  it('is settled by another number on the rate con in the broker\'s format', () => {
    const seen = candidateLoads(['Order 400842931 Load 31449-02309 Phone 555']);
    expect(judgeLoad('400842931', 'cardinal', facts).status).toBe('other');
    expect(judgeLoad('400842931', 'cardinal', facts, seen)).toMatchObject({ status: 'fits', number: '31449-02309' });
  });
});

import { prefixShape, refinedShapes, loadShapes } from '@/lib/loadNumbers';
describe('refined formats with fixed leading digits', () => {
  it('fixes the first digits of a load number', () => {
    expect(prefixShape('40491294')).toBe('40######');
    expect(prefixShape('31449-02309')).toBe('31###-#####');
    expect(loadShapes('40491294')).toEqual(['########', '40######']);
  });
  it('keeps a prefix only when nearly all of a shape\'s loads share it', () => {
    expect(refinedShapes(['40491294', '40501111', '40771234', '40881235', '40999999']).map((s) => s.shape)).toEqual(['40######']);
    expect(refinedShapes(['40491294', '51501111', '62771234', '73881235'])).toEqual([]);
  });
  it('tells brokers with the same digit count apart', () => {
    const f = (k: string, n: string, v: string) => fact(k, n, v);
    const facts = [f('arrive', 'ARRIVE', '########'), f('arrive', 'ARRIVE', '40######'), f('chr', 'CH ROBINSON', '########'), f('chr', 'CH ROBINSON', '85######')];
    expect(judgeLoad('40491294', 'arrive', facts)).toMatchObject({ status: 'fits', specific: true });
    expect(judgeLoad('85681284', 'arrive', facts)).toMatchObject({ status: 'other', others: ['CH ROBINSON'], specific: true });
    expect(judgeLoad('12345678', 'arrive', facts).status).toBe('misfit');
  });
});

import { findLoadOnPages } from '@/lib/loadNumbers';
describe('the billed load number on the documents', () => {
  const pages = [
    { file: 'a.pdf', page: 2, lines: ['Rate Confirmation Order 929775420'] },
    { file: 'a.pdf', page: 4, lines: ['BOL', 'Ref: 4-1102-9987', 'PRO 5535124'] },
  ];
  it('finds a number wherever it is written, however it is punctuated', () => {
    expect(findLoadOnPages('4-1102-9987', pages)).toEqual({ file: 'a.pdf', page: 4 });
    expect(findLoadOnPages('41102 9987', pages)).toEqual({ file: 'a.pdf', page: 4 });
  });
  it('finds nothing for a number that is not there or is too short to mean anything', () => {
    expect(findLoadOnPages('9999999', pages)).toBeNull();
    expect(findLoadOnPages('123', pages)).toBeNull();
  });
});
