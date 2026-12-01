import { describe, expect, it } from 'vitest';
import { learnBatches, parseBatchList, type BatchJob, type BatchOutcome, type LearnSteps } from '@/lib/brokerLearn';

const accounts = [
  { id: 1, label: 'Blue Road Transport' },
  { id: 2, label: 'Red Hill Carriers' },
  { id: 3, label: 'Red Hill Express' },
];
const numbers = (jobs: BatchJob[]) => jobs.map((j) => `${j.accountId}:${j.batchNo}`);

describe('batch list', () => {
  it('takes numbers in any layout for the selected client, once each', () => {
    const list = parseBatchList('101, 102 103\n104;105\n101', accounts, 1);
    expect(numbers(list.jobs)).toEqual(['1:101', '1:102', '1:103', '1:104', '1:105']);
    expect(list.problems).toEqual([]);
  });

  it('takes a client name before a colon, on the line or above it', () => {
    const list = parseBatchList('101\nred hill carriers: 201 202\nRed Hill Express:\n301\n302', accounts, 1);
    expect(numbers(list.jobs)).toEqual(['1:101', '2:201', '2:202', '3:301', '3:302']);
  });

  it('refuses an unclear or unknown name instead of guessing', () => {
    const list = parseBatchList('Red Hill: 201\nNobody:\n999', accounts, 1);
    expect(list.jobs).toEqual([]);
    expect(list.problems).toEqual(['More than one client matches “Red Hill”', 'No client matches “Nobody”']);
  });

  it('points out a line it cannot read', () => {
    expect(parseBatchList('batch 55', accounts, 1).problems).toEqual(['Not read: “batch 55”']);
  });
});

const job = (batchNo: number): BatchJob => ({ accountId: 1, label: 'Blue Road Transport', batchNo });

function fake(overrides: Partial<LearnSteps<number>> = {}) {
  const log: string[] = [];
  const outcomes: BatchOutcome[] = [];
  const steps: LearnSteps<number> = {
    invoices: async () => [1, 2, 3],
    learn: async (_job, key) => ({ invoiceKey: key, sightings: [] }),
    save: async (j, learned) => void log.push(`save ${j.batchNo} ${learned.length}`),
    finished: async (j) => void log.push(`done ${j.batchNo}`),
    ...overrides,
  };
  return { log, outcomes, steps };
}

describe('learning from many batches', () => {
  it('saves each batch before the next and marks it learned', async () => {
    const { log, outcomes, steps } = fake();
    await learnBatches([job(1), job(2)], steps, { stopped: () => false, onBatch: (o) => outcomes.push(o) });
    expect(log).toEqual(['save 1 3', 'done 1', 'save 2 3', 'done 2']);
    expect(outcomes.map((o) => o.status)).toEqual(['learned', 'learned']);
  });

  it('leaves a batch with a failed invoice to be tried again', async () => {
    const { log, outcomes, steps } = fake({
      learn: async (_job, key) => ({ invoiceKey: key, sightings: [], failed: key === 2 ? 'No download' : undefined }),
    });
    await learnBatches([job(1)], steps, { stopped: () => false, onBatch: (o) => outcomes.push(o) });
    expect(log).toEqual(['save 1 3']);
    expect(outcomes[0]).toMatchObject({ status: 'partly', read: 2, message: '1 failed: No download' });
  });

  it('carries on after a batch that cannot be found', async () => {
    const { log, outcomes, steps } = fake({
      invoices: async (j) => {
        if (j.batchNo === 1) throw new Error('Batch 1 was not found');
        return [1];
      },
    });
    await learnBatches([job(1), job(2)], steps, { stopped: () => false, onBatch: (o) => outcomes.push(o) });
    expect(outcomes.map((o) => o.status)).toEqual(['failed', 'learned']);
    expect(log).toEqual(['save 2 1', 'done 2']);
  });

  it('keeps what was read when stopped, without marking the batch learned', async () => {
    let stopped = false;
    const { log, outcomes, steps } = fake({
      learn: async (_job, key) => {
        stopped = true;
        return { invoiceKey: key, sightings: [] };
      },
    });
    await learnBatches([job(1), job(2)], steps, { atOnce: 1, stopped: () => stopped, onBatch: (o) => outcomes.push(o) });
    expect(log).toEqual(['save 1 1']);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ status: 'partly', message: 'Stopped part way' });
  });
});
