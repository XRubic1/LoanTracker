import { describe, expect, it } from 'vitest';
import { findLogos, logoScore, logoSignature, matchLogos, MATCH, type BrokerLogo, type GrayPage } from '@/lib/logoMatch';

/** A repeatable made-up logo: dark and light blocks chosen by a seed. */
function draw(page: GrayPage, left: number, top: number, seed: number, width = 120, height = 40) {
  let n = seed;
  for (let r = 0; r < height; r += 8) {
    for (let c = 0; c < width; c += 8) {
      n = (n * 48271) % 2147483647;
      const shade = n % 2 ? 20 : 235;
      for (let y = r; y < r + 8; y += 1) {
        for (let x = c; x < c + 8; x += 1) page.data[(top + y) * page.width + left + x] = shade;
      }
    }
  }
}
const blank = (): GrayPage => ({ width: 500, height: 640, data: new Uint8Array(500 * 640).fill(255) });
const box = { x: 40 / 500, y: 32 / 640, w: 120 / 500, h: 40 / 640 };

const original = blank();
draw(original, 40, 32, 7);
const signature = logoSignature(original, box)!;
const logo: BrokerLogo = { id: 1, brokerKey: 'acme', brokerName: 'Acme', box, signature, image: '' };

describe('broker logos', () => {
  it('remembers a marked logo but refuses blank paper', () => {
    expect(signature).toBeTruthy();
    expect(logoSignature(blank(), box)).toBeNull();
  });

  it('finds the logo again, also when it has shifted and faded', () => {
    expect(logoScore(original, logo)).toBeGreaterThan(0.99);
    const moved = blank();
    draw(moved, 59, 47, 7);
    // A greyer scan of the same page.
    moved.data = moved.data.map((v) => Math.round(v * 0.75 + 30));
    expect(logoScore(moved, logo)).toBeGreaterThan(MATCH);
  });

  it('does not take another logo, an empty page or one far away for it', () => {
    const other = blank();
    draw(other, 40, 32, 99);
    expect(logoScore(other, logo)).toBeLessThan(MATCH);
    expect(logoScore(blank(), logo)).toBe(0);
    const far = blank();
    draw(far, 320, 500, 7);
    expect(logoScore(far, logo)).toBeLessThan(MATCH);
  });

  it('lists each broker found once', () => {
    const second = blank();
    draw(second, 40, 32, 99);
    const others: BrokerLogo = { ...logo, id: 2, brokerKey: 'zed', brokerName: 'Zed', signature: logoSignature(second, box)! };
    expect(findLogos([original, original, blank()], [logo, others]).map((f) => f.brokerName)).toEqual(['Acme']);
  });
});

describe('matching one invoice', () => {
  const second = blank();
  draw(second, 40, 32, 99);
  const zed: BrokerLogo = { ...logo, id: 2, brokerKey: 'zed', brokerName: 'Zed', signature: logoSignature(second, box)! };
  const names = async (billed: { key: string; namedInText: boolean }, pages: GrayPage[]) =>
    (await matchLogos(pages, [logo, zed], billed, async () => {})).map((f) => f.brokerName);

  it('prefers the billed broker, and looks further only when nothing names that broker', async () => {
    expect(await names({ key: 'acme', namedInText: false }, [original, second])).toEqual(['Acme']);
    expect(await names({ key: 'zed', namedInText: false }, [original])).toEqual(['Acme']);
    expect(await names({ key: 'zed', namedInText: true }, [original])).toEqual([]);
  });
});
