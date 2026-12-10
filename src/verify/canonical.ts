/**
 * Turns any value into a stable string, so two runs can be compared exactly.
 *
 * Distinguishes what JSON loses (undefined, NaN, -0, BigInt, Map, Set, Date, cycles) and leaves
 * out what a rename may change without changing behaviour: function names and source, class
 * names, and error messages, which the engine writes by quoting the source. Object key order
 * is kept, because code can see it.
 */
export function canonical(value: unknown): string {
  return stringify(encode(value, new Map(), 0));
}

// Taken when this module loads, before any code under test runs, so code that replaces one of
// these cannot change how its own results are written down.
const { stringify } = JSON;
const { isArray } = Array;
const { keys } = Object;
const { isView } = ArrayBuffer;
const { apply } = Reflect;
const objectTag = Object.prototype.toString;
const dateTime = Date.prototype.getTime;

function tagOf(value: unknown): string {
  return apply(objectTag, value, []) as string;
}

const MAX_DEPTH = 24;
/** Items written down of an array, map, set or object; past that only how many there are. */
const MAX_ITEMS = 2000;

/** A collection written down, with how many items it has when that is more than MAX_ITEMS. */
const sized = (encoded: { [key: string]: Encoded }, count: number): Encoded =>
  count > MAX_ITEMS ? { ...encoded, size: count } : encoded;

type Encoded = null | boolean | number | string | Encoded[] | { [key: string]: Encoded };

function encode(value: unknown, seen: Map<object, number>, depth: number): Encoded {
  switch (typeof value) {
    case 'undefined':
      return { u: 1 };
    case 'boolean':
    case 'string':
      return value;
    case 'number':
      if (Number.isNaN(value)) return { n: 'NaN' };
      if (Object.is(value, -0)) return { n: '-0' };
      if (!Number.isFinite(value)) return { n: String(value) };
      return value;
    case 'bigint':
      return { big: value.toString() };
    case 'symbol':
      return { sym: value.description ?? '' };
    case 'function':
      return { fn: 1 };
  }
  if (value === null) return null;
  return encodeObject(value as object, seen, depth);
}

function encodeObject(object: object, seen: Map<object, number>, depth: number): Encoded {
  const ref = seen.get(object);
  if (ref !== undefined) return { ref };
  if (depth >= MAX_DEPTH) return { deep: 1 };
  seen.set(object, seen.size);
  const next = (v: unknown) => encode(v, seen, depth + 1);

  if (isArray(object)) return { a: object.slice(0, MAX_ITEMS).map(next), len: object.length };
  return encodeBuiltIn(object, next) ?? encodeFields(object, next);
}

/** A date, regex, map, set, error, promise or typed array, by what tells it apart. */
function encodeBuiltIn(object: object, next: (v: unknown) => Encoded): Encoded | undefined {
  // Tags rather than instanceof, so values from another realm (a vm context) compare the same.
  const tag = tagOf(object);
  switch (tag) {
    case '[object Date]':
      return { date: apply(dateTime, object, []) as number };
    case '[object RegExp]':
      return { re: String(object) };
    case '[object Map]': {
      const items = [...(object as Map<unknown, unknown>)];
      return sized(
        { map: items.slice(0, MAX_ITEMS).map(([k, v]) => [next(k), next(v)]) },
        items.length,
      );
    }
    case '[object Set]': {
      const items = [...(object as Set<unknown>)];
      return sized({ set: items.slice(0, MAX_ITEMS).map(next) }, items.length);
    }
    case '[object Error]':
      // Engine messages quote the source ("xx is not iterable"), which renames change.
      return { err: String((object as Error).name) };
    case '[object Promise]':
      return { promise: 1 };
  }
  if (isView(object)) {
    // A DataView prints as "[object DataView]": write down its bytes instead.
    const data =
      tag === '[object DataView]'
        ? new Uint8Array(object.buffer, object.byteOffset, object.byteLength)
        : object;
    return { view: tag, data: String(data) };
  }
  return undefined;
}

/** A plain object, or any other, as its own fields in order. */
function encodeFields(object: object, next: (v: unknown) => Encoded): Encoded {
  const entries: Encoded[] = [];
  const names = keys(object);
  for (const key of names.slice(0, MAX_ITEMS)) {
    let field: unknown;
    try {
      field = (object as Record<string, unknown>)[key];
    } catch (error) {
      field = { getterThrew: errorName(error) };
    }
    entries.push([key, next(field)]);
  }
  return sized({ o: entries }, names.length);
}

/** The constructor name of a thrown value, which survives renames; messages may not. */
export function errorName(error: unknown): string {
  if (tagOf(error) === '[object Error]') return String((error as Error).name);
  return `non-error:${canonical(error)}`;
}
