/**
 * Remembers one answer per item, valid while the inputs it was made from are the very same values. A batch view
 * that recomputes after every arriving invoice then only works on the invoice that changed, not on all of them.
 */
export type ItemMemo<T> = Map<number, { inputs: readonly unknown[]; value: T }>;

export function memoFor<T>(store: ItemMemo<T>, key: number, inputs: readonly unknown[], make: () => T): T {
  const known = store.get(key);
  if (known && known.inputs.length === inputs.length && known.inputs.every((v, i) => Object.is(v, inputs[i]))) {
    return known.value;
  }
  const value = make();
  store.set(key, { inputs, value });
  return value;
}
