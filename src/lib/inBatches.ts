/**
 * Run a job for every item, a few at once, and give the answers back in the items' order. Used for the portal,
 * which answers one client's three-month windows just as well together as one after another.
 */
export async function atMost<T, R>(limit: number, items: T[], job: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await job(items[i]);
      }
    })
  );
  return out;
}
