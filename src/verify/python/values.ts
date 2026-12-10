/**
 * Arguments for Python calls, as JSON the runner turns back into Python values. Plain JSON
 * stands for itself (null is None, arrays are lists); objects carry a `$` tag for what JSON
 * cannot say: NaN, a function, a tuple, a dict, or an object with attributes.
 */
import type { ValueKit } from '../inputs.ts';

export type PyValue =
  | null
  | boolean
  | number
  | string
  | PyValue[]
  | { $: 'nan' }
  | { $: 'fn' }
  | { $: 'tuple'; items: PyValue[] }
  | { $: 'dict'; items: [string, PyValue][] }
  /** A types.SimpleNamespace, for code that reads fields as attributes. */
  | { $: 'ns'; items: [string, PyValue][] };

const dict = (items: [string, PyValue][]): PyValue => ({ $: 'dict', items });

/** A fixed call's argument, from JSON-like data. Python has no undefined: it becomes None. */
function fromData(value: unknown): PyValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') return Number.isNaN(value) ? { $: 'nan' } : value;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map(fromData);
  if (typeof value === 'function') return { $: 'fn' };
  return dict(Object.entries(value as object).map(([key, item]) => [key, fromData(item)]));
}

/**
 * Python's kit. Values are sent as JSON and rebuilt for every call, so no list or dict is ever
 * shared between calls and `fresh` has nothing to copy.
 */
export const PY_VALUES: ValueKit<PyValue> = {
  strays: [null, 0, '', false, { $: 'nan' }, true, [], dict([]), { $: 'tuple', items: [] }],
  fresh: (stray) => stray,
  number: (value) => value,
  string: (value) => value,
  boolean: (value) => value,
  none: null,
  undefined: null,
  identity: () => ({ $: 'fn' }),
  array: (items) => items,
  object: (fields, hint) => (hint.attributes ? { $: 'ns', items: fields } : dict(fields)),
  fixed: (args) => args.map(fromData),
};
