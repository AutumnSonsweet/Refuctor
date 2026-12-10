import type { Level } from '../types.ts';

/**
 * How far each level goes in Go: the odds every Go transform takes a chance at, and the share of
 * files that get backups. A transform reads its own row from `ctx.tuning`. What no level changes is
 * written once, in `BASE`; each level gives only what it changes. Odds are between 0 and 1.
 */
export interface GoTuning {
  readonly arrowCode: {
    /** A guard turned round, so that what follows it goes inside. */
    readonly invertGuard: number;
    /** An if that returns at the end of a block, where no guard was turned, given an else. */
    readonly elseAfterReturn: number;
  };
  readonly booleanDetour: {
    /** A condition taken the long way round. */
    readonly test: number;
    /** A returned boolean, branched on first. */
    readonly returned: number;
    /** That way round as `c == true` rather than `!!c`. */
    readonly equalsTrue: number;
    /** A comparison written as the negation of its opposite. */
    readonly negate: number;
  };
  readonly cloneFunctions: {
    /** A caller given a copy of a function it calls, before the file nears its size cap. */
    readonly caller: number;
    /** Each other call it makes of the function made on the copy as well. */
    readonly redirect: number;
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
  /** Variables of the package moved into the bag (`transforms/global-bag.ts`). */
  readonly globalBag: {
    /** A declaration whose variables go, before the file nears its size cap. */
    readonly variable: number;
  };
  /** Functions merged into one that does every job (`transforms/god-function.ts`). */
  readonly godFunction: {
    /** The functions that could be merged, merged. */
    readonly merge: number;
    /** Most functions merged into one. */
    readonly most: number;
    /** A call of a merged function made to the merged one instead. */
    readonly call: number;
  };
  /** Code written twice, just in case. */
  readonly justInCase: {
    /** A guard written twice. */
    readonly guard: number;
    /** A variable touched with `_ = x` right after it is declared. */
    readonly touch: number;
  };
  /** Layers that only pass calls on (`transforms/lasagna.ts`). */
  readonly lasagna: {
    /** A function given layers, before the file nears its size cap. */
    readonly layer: number;
    /** Fewest layers a function gets; it may get one more. */
    readonly fewest: number;
  };
  /** Go as it was written before the language or its programmers moved on. */
  readonly oldIdioms: {
    /** An `any` written `interface{}`. */
    readonly any: number;
    /** A `range n` loop written as a three-part one. */
    readonly countedLoop: number;
    /** An `i++` written the long way. */
    readonly step: number;
    /** That as `i += 1` rather than `i = i + 1`. */
    readonly addAssign: number;
    /** An `x := 1` written `var x int = 1`. */
    readonly typed: number;
    /** A case given a `break` at its end. */
    readonly caseBreak: number;
    /** A function that returns nothing given a `return` at its end. */
    readonly finalReturn: number;
  };
  readonly renameLying: {
    /** A name with an opposite that gets it. */
    readonly opposite: number;
    /** A function that gets a lie for a name. */
    readonly lie: number;
    /** A common Go name given one of the lies told about it (`err` as `ok`). */
    readonly told: number;
  };
  /** A variable given a meaningless name. */
  readonly renameMeaningless: number;
  readonly renameStyle: {
    /** A function's name restyled. */
    readonly function: number;
    /** Any other name restyled. */
    readonly other: number;
    /** A receiver called `this`, `self` or `me` rather than restyled. */
    readonly receiver: number;
  };
  /** Counts nobody reads, in the bag (`transforms/write-only.ts`). */
  readonly writeOnly: {
    /** A function that counts its calls, before the file nears its size cap. */
    readonly function: number;
  };
}

const BASE: GoTuning = {
  arrowCode: { invertGuard: 0.5, elseAfterReturn: 0.5 },
  booleanDetour: { test: 0.45, returned: 0.5, equalsTrue: 0.7, negate: 0.5 },
  cloneFunctions: { caller: 0.5, redirect: 0.6 },
  comments: {
    tenfold: 0.5,
    misleading: 0.55,
    aside: 0.35,
    statementAside: 0.07,
    olderVersion: 0.06,
  },
  deadFiles: 0,
  globalBag: { variable: 0.75 },
  godFunction: { merge: 0.7, most: 4, call: 0.5 },
  justInCase: { guard: 0.35, touch: 0.25 },
  lasagna: { layer: 0.6, fewest: 1 },
  oldIdioms: {
    any: 0.6,
    countedLoop: 0.5,
    step: 0.4,
    addAssign: 0.5,
    typed: 0.35,
    caseBreak: 0.35,
    finalReturn: 0.3,
  },
  renameLying: { opposite: 0.9, lie: 0.8, told: 0.9 },
  renameMeaningless: 0.85,
  renameStyle: { function: 0.6, other: 0.4, receiver: 0.6 },
  writeOnly: { function: 0.5 },
};

/** Each level's tuning of the Go engine. */
export const GO_TUNING: Readonly<Record<Level, GoTuning>> = {
  intern: BASE,
  contractor: { ...BASE, deadFiles: 0.15 },
  legacy: { ...BASE, deadFiles: 0.25 },
  summit: {
    ...BASE,
    deadFiles: 0.4,
    globalBag: { variable: 0.9 },
    godFunction: { merge: 0.9, most: 6, call: 0.7 },
    lasagna: { layer: 0.85, fewest: 2 },
    writeOnly: { function: 0.8 },
  },
};
