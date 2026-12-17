import { afterEach, describe, expect, it, vi } from 'vitest';
import { ocrPdfPages, PAGE_TIMEOUT, stopOcr } from '@/lib/ocr';

const hang = () => new Promise<never>(() => {});
const blank = async () => ({ data: { blocks: [] } });
const recognize = vi.hoisted(() => vi.fn());
vi.mock('tesseract.js', () => ({ createWorker: async () => ({ recognize, terminate: async () => {} }) }));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '' }));
vi.mock('pdfjs-dist', () => {
  const page = { rotate: 0, getViewport: () => ({ width: 100, height: 100 }), render: () => ({ promise: Promise.resolve() }) };
  return { GlobalWorkerOptions: {}, getDocument: () => ({ promise: Promise.resolve({ numPages: 2, getPage: async () => page, destroy: async () => {} }) }) };
});
vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ fillRect() {} }) }) });

const started = () => vi.waitFor(() => expect(recognize).toHaveBeenCalled());

afterEach(async () => {
  vi.useRealTimers();
  recognize.mockReset();
  await stopOcr();
});

describe('a recogniser that stops answering', () => {
  it('skips the page that timed out and reads the next', async () => {
    vi.useFakeTimers();
    recognize.mockImplementationOnce(hang).mockImplementation(blank);
    const read = ocrPdfPages(new Uint8Array(1), [1, 2]);
    await started();
    await vi.advanceTimersByTimeAsync(PAGE_TIMEOUT + 10);
    expect([...(await read).keys()]).toEqual([2]);
  });
  it('ends the read when it is stopped', async () => {
    recognize.mockImplementation(hang);
    const read = expect(ocrPdfPages(new Uint8Array(1), [1])).rejects.toThrow('did not answer');
    await started();
    await stopOcr();
    await read;
  });
  it('starts again for a caller that still wants the page', async () => {
    recognize.mockImplementationOnce(hang).mockImplementation(blank);
    const read = ocrPdfPages(new Uint8Array(1), [1], () => true);
    await started();
    await stopOcr();
    expect((await read).has(1)).toBe(true);
  });
});
