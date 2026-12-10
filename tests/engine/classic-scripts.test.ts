// Classic scripts share one global scope with every other script of the page. These cases run
// the scripts a page loads, refuctored and as written, one after another in a single global,
// next to page scripts that stay as they are, and compare what they print. A project shows the
// engine the page; a snippet is taken for the whole page, so the page scripts of a case reach
// it only by the names it had, after it has run.
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { refuctor, refuctorProject } from '../../src/engine/index.ts';
import type { Level } from '../../src/engine/types.ts';

const LEVELS: Level[] = ['intern', 'contractor', 'legacy', 'summit'];
const SEEDS = [1, 2, 3, 4];

interface Case {
  /** Scripts the engine gets, by path, in the order the page loads them. */
  apps: Record<string, string>;
  /** Page scripts the engine leaves alone, inline in the HTML before and after them. */
  before?: string;
  after?: string;
}

/** Runs the scripts in one fresh global, as a page does; returns what they printed. */
function runPage(scripts: readonly string[]): string[] {
  const printed: string[] = [];
  const context = vm.createContext({
    console: { log: (...values: unknown[]) => printed.push(values.map(String).join(' ')) },
  });
  vm.runInContext('globalThis.window = globalThis;', context);
  for (const code of scripts) {
    try {
      vm.runInContext(code, context, { timeout: 5000 });
    } catch (error) {
      printed.push(`threw ${(error as Error).name}`);
    }
  }
  return printed;
}

function pageOf({ apps, before, after }: Case): string {
  const inline = (code?: string) => (code ? `<script>${code}</script>\n` : '');
  const tags = Object.keys(apps).map((path) => `<script src="${path}"></script>\n`);
  return `<!doctype html>\n${inline(before)}${tags.join('')}${inline(after)}`;
}

/** The output of every app script of the case, refuctored as a project with its page. */
function refuctored(c: Case, level: Level, seed: number): { scripts: string[]; changes: number } {
  const files = [
    ...Object.entries(c.apps).map(([path, code]) => ({ path, code })),
    { path: 'index.html', code: pageOf(c) },
  ];
  const result = refuctorProject(files, { level, seed, locale: 'en' });
  const scripts = Object.keys(c.apps).map((path) => {
    const file = result.files.find((f) => f.path === path || ('from' in f && f.from === path));
    if (!file || !('code' in file)) throw new Error(`${path} is gone`);
    return file.code;
  });
  return { scripts, changes: result.runs.reduce((sum, run) => sum + run.changes, 0) };
}

/** Checks the case at every level and seed, as a project and, with one script, as a snippet. */
function samePage(c: Case): void {
  const apps = Object.values(c.apps);
  const page = (scripts: readonly string[]) => runPage([c.before ?? '', ...scripts, c.after ?? '']);
  const expected = page(apps);
  let changes = 0;
  for (const level of LEVELS) {
    for (const seed of SEEDS) {
      const project = refuctored(c, level, seed);
      changes += project.changes;
      expect(page(project.scripts), `project ${level} ${seed}`).toEqual(expected);
      if (apps.length !== 1) continue;
      const snippet = refuctor(apps[0] as string, { level, seed, locale: 'en' });
      if (!snippet.ok) throw new Error(`${level} ${seed}: ${snippet.error.message}`);
      expect(page([snippet.code]), `snippet ${level} ${seed}`).toEqual(expected);
    }
  }
  // The engine did change the scripts, or there was nothing to compare.
  expect(changes).toBeGreaterThan(0);
}

describe('the top of a classic script, which the page shares', () => {
  it('stays as it is when the file replaces one of its functions on the global object', () => {
    samePage({
      apps: {
        'greet.js': `function greet(name) {
  const greeting = 'hi ' + name;
  return greeting;
}
function shout(name) {
  const loud = greet(name).toUpperCase();
  return loud + '!';
}
console.log(shout('ann'));
window.greet = function (name) {
  return 'yo ' + name;
};
console.log(shout('bob'));
`,
      },
    });
  });

  it('stays as it is when the file reaches its globals by computed names', () => {
    samePage({
      apps: {
        'pick.js': `function format(n) {
  const text = String(n);
  return text.padStart(3, '0');
}
function report(items) {
  let out = '';
  for (const item of items) {
    out += format(item) + ';';
  }
  return out;
}
const names = ['format', 'report'];
console.log(window[names[1]]([1, 2]), this[names[0]](7), report([3]));
`,
      },
    });
  });

  it('stays as it is when the file runs code from text while it loads', () => {
    samePage({
      apps: {
        'text.js': `function double(n) {
  const twice = n * 2;
  return twice;
}
function quad(n) {
  const again = double(double(n));
  return again;
}
console.log(Function('return quad(2)')(), (0, eval)('double(5)'), quad(3));
`,
      },
    });
  });

  it('keeps its old names, for scripts that run after it, when it changes them', () => {
    const app = `function greet(name) {
  const greeting = 'hi ' + name;
  return greeting;
}
function shout(name) {
  const loud = greet(name).toUpperCase();
  return loud + '!';
}
console.log(shout('ann'));
`;
    samePage({
      apps: { 'greet.js': app },
      after: `console.log(globalThis.greet('bob'), window.shout('amy'), this.greet('cy'));
console.log(Function('return shout("dee")')(), (0, eval)('greet("eve")'), typeof greet);`,
    });
    // Alone, the file is the whole page: its names change, and the old ones stay as aliases.
    const aliased = SEEDS.some((seed) => {
      const result = refuctor(app, { level: 'summit', seed, locale: 'en' });
      return (
        result.ok &&
        /^var greet = \w+;$/m.test(result.code) &&
        !/^function greet\(/m.test(result.code)
      );
    });
    expect(aliased).toBe(true);
  });

  it('keeps the alias of a class reading it, however often the class is renamed', () => {
    // A class's binding comes up twice in one rename pass, from its own scope too.
    samePage({
      apps: {
        'box.js': `class Box {
  constructor(name) {
    this.name = name;
    this.items = [];
  }
  add(item) {
    if (this.items.length > 2) return false;
    this.items.push(item);
    return true;
  }
}
function fill(box, count) {
  let added = 0;
  for (let i = 0; i < count; i++) if (box.add(i)) added++;
  return added;
}
const shelf = new Box('shelf');
console.log(fill(shelf, 5), shelf.items.length);
`,
      },
      after: "console.log(new Box('crate').add(1), fill(new Box('bin'), 2), shelf.name);",
    });
  });

  it('stays as it is for another script of the project that replaces one of its functions', () => {
    samePage({
      apps: {
        'report.js': `function format(n) {
  const text = String(n);
  return text.padStart(3, '0');
}
function report(items) {
  let out = '';
  for (const item of items) {
    out += format(item) + ';';
  }
  return out;
}
function summary(items) {
  const count = items.length;
  if (count === 0) {
    return 'none';
  }
  return format(count) + ' items: ' + report(items);
}
console.log(report([1, 2]), summary([3]));
`,
        'theme.js': `window.format = function (n) {
  return '#' + n;
};
`,
      },
      after: 'console.log(report([4]), summary([5, 6]), summary([]));',
    });
  });

  it('stays as it is where the other scripts of the page use it', () => {
    samePage({
      apps: {
        'lib.js': `var TAX = 0.1;
let rounding = 2;
function total(items) {
  let sum = 0;
  for (const item of items) {
    sum += item.price;
  }
  return sum;
}
`,
        'app.js': `function receipt(items) {
  const subtotal = total(items);
  const taxed = subtotal * (1 + TAX);
  return taxed.toFixed(rounding);
}
function line(items) {
  const count = items.length;
  if (count > 1) {
    return count + ' items, ' + receipt(items);
  }
  return receipt(items);
}
console.log(line([{ price: 10 }, { price: 5 }]));
`,
      },
      after: `rounding = 0;
console.log(total([{ price: 1 }]), receipt([{ price: 7 }]), line([]));`,
    });
  });

  it('keeps the global bag off the names of inline scripts', () => {
    samePage({
      apps: {
        'cart.js': `function price(items) {
  let sum = 0;
  let count = 0;
  for (const item of items) {
    sum += item.price;
    count += 1;
  }
  const average = count ? sum / count : 0;
  return sum + average * 0;
}
function label(items) {
  const total = price(items);
  const text = 'total ' + total;
  return text;
}
`,
      },
      before: 'var G = { ready: true }; var GLOBAL = 1; var store = { n: 2 }; var App = 3;',
      after: `console.log(label([{ price: 3 }, { price: 4 }]));
console.log(G.ready, GLOBAL, store.n, App, typeof G);`,
    });
  });
});

describe('sloppy code ties bindings together', () => {
  it('a function declared in a block is also a variable of the function around it', () => {
    samePage({
      apps: {
        'block.js': `function total(flag) {
  try {
    function helper(a) {
      const next = a + 1;
      return next;
    }
  } finally {
  }
  const pick = flag ? 1 : 2;
  return helper(pick);
}
function both(flag) {
  if (flag) {
    function inner() { return 'yes'; }
  }
  const kind = typeof inner;
  return kind + (flag ? inner() : '');
}
console.log(total(true), total(false), both(true), both(false));
`,
      },
    });
  });

  it('a var in a catch block writes to the catch parameter of the same name', () => {
    samePage({
      apps: {
        'caught.js': `function caught(n) {
  try {
    throw n;
  } catch (e) {
    var e = n * 10;
  }
  const kind = typeof e;
  return kind;
}
function twice(n) {
  const first = caught(n);
  const second = caught(n + 1);
  return first + second;
}
console.log(caught(2), twice(3));
`,
      },
    });
  });
});

describe('code inside a classic script still changes, safely', () => {
  it('layers keep a strict function from seeing the global object as this', () => {
    samePage({
      apps: {
        'strict.js': `(function () {
  function check() {
    'use strict';
    const free = this === undefined;
    return free;
  }
  function run() {
    const result = check();
    return result;
  }
  function again() {
    const both = check() && run();
    return both;
  }
  console.log(run(), again(), check());
})();
`,
      },
    });
  });

  it('a const function stays in its temporal dead zone until it is declared', () => {
    samePage({
      apps: {
        'tdz.js': `(function () {
  function boot() {
    try {
      return format(console.log('argument evaluated'));
    } catch (e) {
      return e.name;
    }
  }
  console.log(boot());
  const format = (v) => {
    const s = String(v);
    return s.padStart(3, '0');
  };
  function later(v) {
    const done = format(v);
    return done;
  }
  console.log(format(7), later(8), boot());
})();
`,
      },
    });
  });

  it('a tagged template gets the same template object on every call', () => {
    samePage({
      apps: {
        'tagged.js': `(function () {
  const seen = new Set();
  function tag(strings) {
    seen.add(strings);
    return strings[0];
  }
  function render(item) {
    if (item > 1) {
      return tag\`many\` + item;
    }
    return tag\`one\` + item;
  }
  function list(items) {
    let out = '';
    for (const item of items) {
      out += render(item);
    }
    return out;
  }
  console.log(render(1), render(2), render(3), list([1, 2, 3]), render(4), seen.size);
})();
`,
      },
    });
  });

  it('names stay where the code reads them', () => {
    samePage({
      apps: {
        'names.js': `(function () {
  class Shape {
    describe() {
      const kind = this.constructor.name;
      return kind;
    }
  }
  class Square extends Shape {}
  function makeAdder(n) {
    const add = function (x) {
      return x + n;
    };
    return add;
  }
  function area(side) {
    const value = side * side;
    return value;
  }
  console.log(new Square().describe(), makeAdder.name, makeAdder(2).name, area.name, area(3));
})();
`,
      },
    });
  });
});
