import type { Level } from './types.ts';

/**
 * How far each level goes in JavaScript and TypeScript: the odds every transform takes a chance
 * at, and the counts that grow with the level. A transform reads its own row from `ctx.tuning`.
 * What no level changes is written once, in `BASE`; each level gives only what it changes. Odds
 * are between 0 and 1; a transform that does not run at a level ignores its row there.
 *
 * The Go and Python engines have tables of their own (`go/tuning.ts`, `python/tuning.ts`). The
 * odds of the name helpers the engines share are written in the helpers (`lies.ts`, `restyle.ts`).
 */
export interface Tuning {
  /** A function that may take `any` and does. */
  readonly anyTypes: number;
  readonly arrowCode: {
    /** A `return c ? a : b` or `x = c ? a : b` unfolded into if/else. */
    readonly ternary: number;
    /** An `if (a && b)` split into two ifs. */
    readonly splitIf: number;
  };
  readonly booleanDetour: {
    /** A test that only needs truthiness, taken the long way round. */
    readonly test: number;
    /** A returned boolean, branched on first. */
    readonly returned: number;
  };
  readonly cloneFunctions: {
    /** Most copies made of functions in a file. */
    readonly most: number;
    /** A function copied, before the file nears its size cap. */
    readonly copy: number;
  };
  readonly comments: {
    /** A number in the old version of a line made ten times bigger rather than one more. */
    readonly tenfold: number;
    /** A function given a comment that misleads. */
    readonly misleading: number;
    /** A function without one given an aside. */
    readonly aside: number;
    /** A statement in a function given an aside. */
    readonly statementAside: number;
    /** A statement given an older version of itself, commented out, when it gets no aside. */
    readonly olderVersion: number;
  };
  /** A file that gets a dead copy. */
  readonly deadFiles: number;
  readonly discardedCalls: {
    /** A call on a number that goes through JSON.parse as well as JSON.stringify. */
    readonly roundTrip: number;
    /** A numeric variable followed by a call whose result is dropped. */
    readonly onNumber: number;
    /** A function that starts with one, on a literal. */
    readonly onFunction: number;
  };
  readonly globalBag: {
    /** A function whose variables go into the bag, before the file nears its size cap. */
    readonly function: number;
    /** A variable of it that goes. */
    readonly variable: number;
  };
  readonly godFunction: {
    /** A group of functions that could be merged, merged. */
    readonly merge: number;
    /** Most functions merged into one. */
    readonly most: number;
    /** Most flags the merged function takes. */
    readonly flags: number;
    /** A flag a call passes as true. */
    readonly flag: number;
    /** A call to a merged function made on the merged one instead. */
    readonly call: number;
  };
  readonly lasagna: {
    /** A function given layers, before the file nears its size cap. */
    readonly layer: number;
    /** A layer that copies the parameters rather than passing `...args` on. */
    readonly copy: number;
    /** Fewest layers a function gets; it may get up to two more. */
    readonly fewest: number;
  };
  /** A number, string or boolean type written as an alias that lies. */
  readonly lyingTypes: number;
  readonly moveFiles: {
    /** A movable file that moves. */
    readonly move: number;
    /** Two folders down rather than one. */
    readonly deeper: number;
    /** A new name rather than its own. */
    readonly renamed: number;
  };
  readonly relayFiles: {
    /** An import that goes through relays. */
    readonly relay: number;
    /** A relay in a folder of its own. */
    readonly nested: number;
    /** Most relays an import goes through. */
    readonly depth: number;
  };
  readonly renameLying: {
    /** A name with an opposite that gets it. */
    readonly opposite: number;
    /** A function that gets a lie for a name. */
    readonly lie: number;
  };
  /** A variable given a meaningless name. */
  readonly renameMeaningless: number;
  readonly renameStyle: {
    /** A function's name restyled. */
    readonly function: number;
    /** Any other name restyled. */
    readonly other: number;
  };
  /** A variable that takes over one whose life has ended. */
  readonly reuseVariables: number;
  readonly typeDolls: {
    /** A type wrapped in a doll. */
    readonly type: number;
    /** A member read on an object asserted non-null. */
    readonly nonNull: number;
    /** A function's signature written again as an overload. */
    readonly overload: number;
  };
  readonly uselessOps: {
    /** A write to a number followed by one that changes nothing. */
    readonly identity: number;
    /** Most of those after the writes to one variable. */
    readonly most: number;
    /** A statement put behind a guard that always holds. */
    readonly guard: number;
  };
  readonly writeOnly: {
    /** A function that writes to the bag, before the file nears its size cap. */
    readonly function: number;
    /** A variable whose last value it writes there. */
    readonly last: number;
    /** A mark it sets before it returns. */
    readonly mark: number;
    /** A counter it adds to. */
    readonly counter: number;
  };
}

const BASE: Tuning = {
  anyTypes: 0.6,
  arrowCode: { ternary: 0.7, splitIf: 0.7 },
  booleanDetour: { test: 0.45, returned: 0.5 },
  cloneFunctions: { most: 4, copy: 0.6 },
  comments: {
    tenfold: 0.5,
    misleading: 0.55,
    aside: 0.35,
    statementAside: 0.07,
    olderVersion: 0.06,
  },
  deadFiles: 0,
  discardedCalls: { roundTrip: 0.6, onNumber: 0.5, onFunction: 0.25 },
  globalBag: { function: 0.65, variable: 0.8 },
  godFunction: { merge: 0.7, most: 4, flags: 2, flag: 0.5, call: 0.7 },
  lasagna: { layer: 0.6, copy: 0.6, fewest: 1 },
  lyingTypes: 0.5,
  moveFiles: { move: 0, deeper: 0.3, renamed: 0.5 },
  relayFiles: { relay: 0, nested: 0.4, depth: 1 },
  renameLying: { opposite: 0.9, lie: 0.8 },
  renameMeaningless: 0.85,
  renameStyle: { function: 0.6, other: 0.4 },
  reuseVariables: 0.85,
  typeDolls: { type: 0.35, nonNull: 0.25, overload: 0.3 },
  uselessOps: { identity: 0.4, most: 3, guard: 0.3 },
  writeOnly: { function: 0.5, last: 0.4, mark: 0.5, counter: 0.6 },
};

/** Each level's tuning. */
export const TUNING: Readonly<Record<Level, Tuning>> = {
  intern: BASE,
  contractor: { ...BASE, deadFiles: 0.15 },
  legacy: {
    ...BASE,
    deadFiles: 0.25,
    moveFiles: { ...BASE.moveFiles, move: 0.3 },
    relayFiles: { ...BASE.relayFiles, relay: 0.25 },
  },
  summit: {
    ...BASE,
    cloneFunctions: { ...BASE.cloneFunctions, most: 8 },
    deadFiles: 0.4,
    globalBag: { ...BASE.globalBag, function: 0.85 },
    godFunction: { ...BASE.godFunction, merge: 0.9, most: 7, flags: 4 },
    lasagna: { ...BASE.lasagna, layer: 0.85, fewest: 2 },
    moveFiles: { ...BASE.moveFiles, move: 0.5 },
    relayFiles: { ...BASE.relayFiles, relay: 0.4, depth: 2 },
    writeOnly: { ...BASE.writeOnly, function: 0.8 },
  },
};
