import { describe, expect, it } from 'vitest';
import { assessMcCredit } from './mcCredit';
import type { McCreditRecord } from './mcCreditTypes';

const rec = (over: Partial<McCreditRecord>): McCreditRecord => ({ source: 'compass', mc: '1', company: 'ACME', creditRating: 'A', paydex: 25, creditScore: 90, ...over });
const run = (results: McCreditRecord[]) => assessMcCredit({ mc: '1', queriedAt: '', results });

describe('assessMcCredit', () => {
  it('has no verdict without records', () => expect(run([]).verdict).toBe('unknown'));
  it('likes a fast, high-scoring broker', () => expect(run([rec({})]).verdict).toBe('good'));
  it('flags a slow payer', () => expect(run([rec({ paydex: 55 })]).verdict).toBe('caution'));
  it('avoids a No Buy broker', () => expect(run([rec({ noBuy: 'NO BUY' })]).verdict).toBe('avoid'));
});
