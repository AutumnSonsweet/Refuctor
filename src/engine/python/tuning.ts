import type { Level } from '../types.ts';

/**
 * How far each level goes in Python: the odds every Python transform takes a chance at, the counts
 * that grow with the level, and the shares of modules a project run moves, relays through or backs
 * up. A transform reads its own row from `ctx.tuning`. What no level changes is written once, in
 * `BASE`; each level gives only what it changes. Odds are between 0 and 1; a transform that does
 * not run at a level ignores its row there.
 */
export interface PyTuning {
  readonly arrowCode: {
    /** A statement that picks a value with `a if c else b` unfolded into if/else. */
    readonly ternary: number;
    /** An `if a and b:` split into two ifs. */
    readonly splitIf: number;
  };
  readonly booleanDetour: {
    /** A test that only needs truthiness, taken the long way round. */
    readonly test: number;
    /** A returned boolean, branched on first. */
    readonly returned: number;
    /** A comparison written as the negation of its opposite. */
    readonly negate: number;
    /** An `a if c else b` written with `and` and `or`. */
    readonly andOr: number;
  };
  readonly cloneFunctions: {
    /** Most copies made of a function. */
    readonly most: number;
    /** A call given a copy of the function it calls, before the file nears its size cap. */
    readonly copy: number;
  };
  readonly comments: {
    /** A number in the old version of a line made ten times bigger rather than one more. */
    readonly tenfold: number;
    /** A function given a comment that misleads. */
    readonly misleading: number;
    /** A function without one given an aside. */
    readonly aside: number;
    /** A function without a docstring given one that misleads. */
    readonly docstring: number;
    /** A statement in a function given an aside. */
    readonly statementAside: number;
    /** A statement given an older version of itself, commented out, when it gets no aside. */
    readonly olderVersion: number;
  };
  /** A module that gets a backup. */
  readonly deadFiles: number;
  readonly discardedCalls: {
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
    /** The functions that could be merged, merged. */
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
  /** Code written just in case. */
  readonly justInCase: {
    /** A function that declares `global` the module-level names it only reads. */
    readonly global: number;
    /** A function that imports again a module the module has imported. */
    readonly localImport: number;
    /** A statement that cannot fail put in a `try`. */
    readonly needlessTry: number;
  };
  readonly lasagna: {
    /** A function given layers, before the file nears its size cap. */
    readonly layer: number;
    /** A layer that copies the parameters rather than passing `*args` on. */
    readonly copy: number;
    /** Fewest layers a function gets; it may get up to two more. */
    readonly fewest: number;
  };
  readonly lyingHints: {
    /** A variable given a type hint that lies. */
    readonly variable: number;
    /** A parameter given one. */
    readonly parameter: number;
    /** A function given a return type that lies. */
    readonly returned: number;
  };
  readonly moveFiles: {
    /** A movable module that moves. */
    readonly move: number;
    /** Two folders down rather than one. */
    readonly deeper: number;
    /** A new name rather than its own. */
    readonly renamed: number;
  };
  /** Python as it was written before the language or its programmers moved on. */
  readonly oldIdioms: {
    /** Two simple statements joined on one line with `;`. */
    readonly joinedLines: number;
    /** A value given parentheses that change nothing, `return (x)`. */
    readonly parentheses: number;
    /** An f-string written with `.format()`. */
    readonly format: number;
    /** A loop over a list written over its indices. */
    readonly indexedLoop: number;
    /** A dict looped over or asked about through `.keys()`. */
    readonly keysView: number;
    /** A class given `object` as its base. */
    readonly objectBase: number;
    /** A `super()` given its class and instance. */
    readonly explicitSuper: number;
    /** A comprehension unrolled into a loop. */
    readonly unrolled: number;
    /** A `for` loop written as a `while` loop. */
    readonly whileLoop: number;
  };
  readonly relayFiles: {
    /** An import that goes through relays. */
    readonly relay: number;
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

const BASE: PyTuning = {
  arrowCode: { ternary: 0.7, splitIf: 0.7 },
  booleanDetour: { test: 0.45, returned: 0.5, negate: 0.5, andOr: 0.5 },
  cloneFunctions: { most: 4, copy: 0.6 },
  comments: {
    tenfold: 0.5,
    misleading: 0.55,
    aside: 0.35,
    docstring: 0.3,
    statementAside: 0.07,
    olderVersion: 0.06,
  },
  deadFiles: 0,
  discardedCalls: { onNumber: 0.5, onFunction: 0.25 },
  globalBag: { function: 0.65, variable: 0.8 },
  godFunction: { merge: 0.7, most: 4, flags: 2, flag: 0.5, call: 0.7 },
  justInCase: { global: 0.35, localImport: 0.4, needlessTry: 0.25 },
  lasagna: { layer: 0.6, copy: 0.6, fewest: 1 },
  lyingHints: { variable: 0.3, parameter: 0.25, returned: 0.3 },
  moveFiles: { move: 0, deeper: 0.3, renamed: 0.5 },
  oldIdioms: {
    joinedLines: 0.25,
    parentheses: 0.3,
    format: 0.5,
    indexedLoop: 0.5,
    keysView: 0.5,
    objectBase: 0.6,
    explicitSuper: 0.6,
    unrolled: 0.5,
    whileLoop: 0.35,
  },
  relayFiles: { relay: 0, depth: 1 },
  renameLying: { opposite: 0.9, lie: 0.8 },
  renameMeaningless: 0.85,
  renameStyle: { function: 0.6, other: 0.4 },
  reuseVariables: 0.85,
  uselessOps: { identity: 0.4, most: 3, guard: 0.3 },
  writeOnly: { function: 0.5, last: 0.4, mark: 0.5, counter: 0.6 },
};

/** Each level's tuning of the Python engine. */
export const PY_TUNING: Readonly<Record<Level, PyTuning>> = {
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
