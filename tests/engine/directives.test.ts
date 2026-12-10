/**
 * `@ts-expect-error` and `@ts-ignore` keep speaking for the lines they held errors back on: code
 * that type-checks only with them type-checks after any level, in either language, with any seed.
 * The transforms wrap such lines in `if`s and `try`s, put lines before them, copy them, split
 * conditions and give looser types to what they read, and the printer spreads objects over lines.
 */
import { expect, it } from 'vitest';
import { parse } from '../../src/engine/ast.ts';
import { hasDirective, markDirectives, printWithDirectives } from '../../src/engine/directives.ts';
import {
  LEVELS,
  type ProjectFile,
  refuctorProject,
  SCRIPT_TRANSFORM_IDS,
  TRANSFORM_IDS,
  TYPESCRIPT_TRANSFORM_IDS,
} from '../../src/engine/index.ts';
import { typeErrors } from '../helpers/tsc.ts';

const SEEDS = [1, 2, 3];
const LOCALES = ['zh', 'en'] as const;

const CONFIG = JSON.stringify({
  compilerOptions: {
    strict: true,
    target: 'esnext',
    module: 'esnext',
    moduleResolution: 'bundler',
    lib: ['esnext'],
  },
});

/** Lines in loops, declarations and callbacks. */
const LOOPS = `interface Item { price: number; qty: number }

export function total(items: Item[], rate: number): number {
  let sum = 0;
  for (const item of items) {
    // @ts-expect-error the old API passed strings
    sum += item.price * item.qty * (rate as string);
  }
  return sum;
}

export function label(n: number): string {
  // @ts-ignore legacy
  const text: number = String(n);
  return \`\${text}\`;
}

export function scale(items: Item[], by: number): Item[] {
  return items.map((item) => {
    // @ts-expect-error wrong on purpose
    const qty: string = item.qty * by;
    return { ...item, qty: Number(qty) };
  });
}
`;

/** At the top, in conditions, in methods, before an argument, deep in branches. */
const PLACES = `interface User { name: string; age: number }

const users: User[] = [];

// @ts-expect-error at the top
const first: string = users.length;

export function find(name: string): User | undefined {
  if (name === '') return undefined;
  // @ts-expect-error a number for a name
  if (users.some((u) => u.name === 42)) return undefined;
  for (let i = 0; i < users.length; i++) {
    const user = users[i];
    if (!user) continue;
    // @ts-expect-error in a loop
    if (user.name === name && user.age === 'old') return user;
  }
  return undefined;
}

export function rename(user: User, to: string): User {
  const copy = { ...user };
  // @ts-ignore wrong type, kept from the old code
  copy.age = to;
  copy.name = to.trim();
  return copy;
}

export class Store {
  private items: Map<string, number> = new Map();

  put(key: string, value: number): void {
    if (value < 0) throw new Error('negative');
    // @ts-expect-error a string for a number
    this.items.set(key, String(value));
  }

  get(key: string): number {
    const found = this.items.get(key);
    // @ts-expect-error undefined is possible
    const sure: number = found;
    return sure + first.length;
  }
}

export function sum(values: number[]): number {
  let total = 0;
  for (const value of values) {
    if (value > 100) {
      // @ts-expect-error deep in
      total += value.toFixed(2);
    } else {
      total += value;
    }
  }
  return Math.round(
    // @ts-expect-error an argument
    total.toString(),
  );
}

export const describe = (user: User): string => {
  const parts = [user.name, String(user.age)];
  // @ts-expect-error not a string array
  const joined: number[] = parts;
  return parts.join(' ') + joined.length;
};
`;

/** Ternaries, cases, fields, exports, objects on one line, and calls to functions made looser. */
const MORE = `type Shape = { kind: 'circle'; r: number } | { kind: 'square'; side: number };

export function area(shape: Shape, scale: number): number {
  // @ts-expect-error first in the body
  const unit: string = scale;
  if (shape.kind === 'circle') {
    // @ts-expect-error a ternary that unfolds
    return shape.r > 0 ? Math.PI * shape.r * shape.r : shape.side;
  }
  let out = 0;
  // @ts-expect-error an assignment that unfolds
  out = scale > 1 ? shape.side * shape.side : shape.r;
  // @ts-expect-error the left of an and
  if (shape.side.length > 0 && scale > 0) out = out * scale;
  return out + unit.length;
}

export function pick(code: number): string {
  let name = 'none';
  switch (code) {
    case 1:
      // @ts-expect-error in a case
      name = code;
      break;
    case 2: {
      /* @ts-expect-error a block comment */
      name = code + 1;
      break;
    }
    default:
      name = String(code);
  }
  return name;
}

export class Counter {
  // @ts-expect-error a field
  count: number = 'zero';
  private step = 1;

  bump(by: number): number {
    let next = this.count + this.step;
    // @ts-ignore a reused variable
    next = String(next + by);
    this.count = next;
    return next;
  }
}

export function report(rows: { id: number; tags: string[] }[], label: string): string[] {
  const out: string[] = [];
  for (const row of rows) {
    // @ts-expect-error an object over lines
    out.push({ id: row.id /* the key */, tags: row.tags, label, extra: true }.id);
    if (row.tags.length === 0) continue;
    // @ts-expect-error a call with the wrong count
    out.push(label.padStart(2, ' ', 3));
  }
  return out;
}

export function loose(value: number, factor: number): number {
  // @ts-expect-error made right by a looser type
  const half: string = value * factor;
  return half.length;
}

// @ts-expect-error exported at the top
export const LIMIT: string = 10;

export function double(value: number): number {
  return value * 2;
}

/** How many there are, said wrongly. */
// @ts-expect-error under a doc comment
export const COUNT: string = double(2);

export function tally(values: number[]): number {
  /** What has been counted so far. */
  // @ts-expect-error under a doc comment in a function
  let count: number = values.join();
  count = 0;
  for (const v of values) {
    // @ts-expect-error a write of the wrong type
    count = String(v);
  }
  return count + values.length;
}

export function caller(values: number[]): number {
  // @ts-expect-error a string where a number goes
  const sum = tally('1, 2') + loose(1, 2);
  // @ts-expect-error a string for a function that could take any
  const twice = double('2');
  // @ts-expect-error a call to a function that may take any
  return sum + twice + area({ kind: 'triangle' }, 2) + values.length;
}
`;

const INPUT: ProjectFile[] = [
  { path: 'tsconfig.json', code: CONFIG },
  { path: 'src/loops.ts', code: LOOPS },
  { path: 'src/places.ts', code: PLACES },
  { path: 'src/more.ts', code: MORE },
];

it('no output has a type error where the input held them all back', () => {
  const outputs = LEVELS.flatMap((level) =>
    LOCALES.flatMap((locale) =>
      SEEDS.map((seed) => ({
        name: `${level} (${locale}) seed ${seed}`,
        result: refuctorProject(INPUT, { level, locale, seed, entries: ['src/more.ts'] }),
      })),
    ),
  );
  // Each transform alone too, as at summit, where the others would hide a slip.
  const alone = [...SCRIPT_TRANSFORM_IDS, ...TYPESCRIPT_TRANSFORM_IDS].flatMap((only) =>
    SEEDS.map((seed) => ({
      name: `${only} alone, seed ${seed}`,
      result: refuctorProject(INPUT, {
        level: 'summit',
        locale: 'en',
        seed,
        entries: ['src/more.ts'],
        skip: TRANSFORM_IDS.filter((id) => id !== only),
      }),
    })),
  );
  expect(typeErrors(INPUT, [...outputs, ...alone])).toBe('');
}, 120_000);

it('reads directives as tsc does: line comments that start with one, block comments that end with one', () => {
  const parsed = parse(
    `// @ts-expect-error
const a: string = 1;
/* @ts-ignore */
const b: string = 1;
/*
  @ts-expect-error on the last line */
const c: string = 1;
/**
 * @ts-expect-error not on the last line
 */
const d: string = '';
// not @ts-ignore
const e: string = '';
// @ts-ignored, read as @ts-ignore
const f: string = 1;
/* @ts-expect-error on the first line
 */
const g: string = '';
//* @ts-ignore after a star
const h: string = '';
`,
    'ts',
  );
  if (!parsed.ok) throw new Error('does not parse');
  markDirectives(parsed.file);
  expect(parsed.file.program.body.map(hasDirective)).toEqual([
    true,
    true,
    true,
    false,
    false,
    true,
    false,
    false,
  ]);
});

it('prints a file with directives without changing its tree', () => {
  const parsed = parse(
    `export function f(rows: { id: number }[]): string[] {
  const out: string[] = [];
  // @ts-expect-error an object over lines
  for (const row of rows) out.push({ id: row.id, more: true }.id);
  return out;
}
`,
    'ts',
  );
  if (!parsed.ok) throw new Error('does not parse');
  markDirectives(parsed.file);
  const once = printWithDirectives(parsed.file);
  expect(once).toContain('for (const row of rows) out.push({ id: row.id, more: true }.id);');
  expect(printWithDirectives(parsed.file)).toBe(once);
});

/** The line under each directive with the given text, in every file of every output. */
function linesUnder(text: string, level: (typeof LEVELS)[number]): string[] {
  return SEEDS.flatMap((seed) =>
    refuctorProject(INPUT, { level, locale: 'en', seed }).files.flatMap((file) => {
      if (file.status === 'deleted') return [];
      const lines = file.code.split('\n');
      return lines.flatMap((line, i) => (line.includes(text) ? [lines[i + 1] ?? ''] : []));
    }),
  );
}

it('prints a line written on one line under a directive on one line, comments and all', () => {
  const under = linesUnder('@ts-expect-error an object over lines', 'intern');
  expect(under.length).toBeGreaterThan(0);
  for (const line of under) expect(line).toContain('/* the key */');
  for (const line of under) expect(line).toMatch(/\.push\(\{ id: .*\}\.id\);$/);
});

it('takes nothing into a line a directive stands above', () => {
  // An early return would take the rest of its function into an else.
  const under = linesUnder('@ts-expect-error a number for a name', 'contractor');
  expect(under.length).toBeGreaterThan(0);
  for (const line of under) expect(line).toMatch(/^\s*if \(.*\) return undefined;$/);
});
