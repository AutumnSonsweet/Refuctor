/**
 * What the transforms may ask about a file as it stands: its scopes and variables, the variables
 * that must keep their names, whether names can be followed at all, and what the rest of the
 * program could notice of a change (`observe.ts`). Worked out afresh each time a transform leaves
 * the file changed, as nodes do not last from one reading to the next.
 */
import type { SyntaxProblem } from '../types.ts';
import { recursiveDefinitions } from './calls.ts';
import { blindReason, freezeHazards, stringWords } from './hazards.ts';
import { listingOf, mayBeOwn } from './listing.ts';
import { ALONE, holdsOwnModule, type ModuleFacts } from './observe.ts';
import { readsOf } from './readers.ts';
import { buildScopes, type Scopes, type Variable } from './scopes.ts';
import { loadedBy } from './stdlib.ts';
import type { PyNode } from './tree.ts';

export interface Analysis extends Scopes {
  /** Why no name in the file can be followed safely, if that is so: renames skip the file. */
  readonly blind: string | undefined;
  /**
   * Every word of the strings that do something, as getattr could look a name up by it, and in a
   * project the words of its other files that could name something here (see `project.ts`).
   */
  readonly words: Words;
  /** What the rest of the program shows of itself. */
  readonly facts: ModuleFacts;
  /**
   * Whether some code may list the module's names (`listing.ts`), the module itself or code
   * elsewhere: then no module-level name changes, and none is added (`PyNameBook`).
   */
  readonly listed: boolean;
  /**
   * Whether something may read the docstrings of what the module defines (`readers.ts`): the
   * module itself, a module it imports from outside the standard library, which may read whatever
   * it is handed, or any module of the program.
   */
  readonly docsRead: boolean;
  /** Whether something may read the annotations of what the module defines, the same way. */
  readonly hintsRead: boolean;
  /**
   * Whether a module-level name was the module's when it came in, so that code elsewhere may
   * import it or call it by it: a function renamed from such a name keeps it as an alias. Names
   * the transforms gave are nobody else's.
   */
  isInterface(name: string): boolean;
  /**
   * Whether `import module` finds the standard library's module wherever the code runs: no
   * module or folder of the program, or beside the file, goes by its name or by the name of a
   * module the import loads (`loadedBy`).
   */
  importable(module: string): boolean;
  /**
   * Whether a function, lambda or class may be running more than once at a time, as what it calls
   * may call it back by any way the engine can see or not (`calls.ts`). Worked out on first asking.
   */
  mayRecurse(definition: PyNode): boolean;
}

/** Words to look a name up in. */
export interface Words {
  has(word: string): boolean;
}

export type Analyzed = { ok: true; analysis: Analysis } | { ok: false; error: SyntaxProblem };

/** A module-level variable of a module whose names some code may list: it keeps its name. */
function freezeListed(variable: Variable): void {
  variable.fixed ??= 'some code lists the names of the module';
  delete variable.nameRead;
}

/** What the readings of a module before this one know, which the code no longer shows. */
export interface Earlier {
  /** The module-level names it came in with. */
  readonly interface: ReadonlySet<string>;
  /** The functions god-function made (`PyContext.merged`). */
  readonly merged: ReadonlySet<string>;
}

/**
 * `facts`: what the rest of the program shows. `namesKept`: whether renames may put function
 * names back (`freezeHazards`). `earlier`: what earlier readings know, when this is not the first
 * reading of the module; on the first, its names are this reading's own, and nothing is merged.
 */
export function analyze(
  source: string,
  root: PyNode,
  facts: ModuleFacts = ALONE,
  namesKept = true,
  earlier?: Earlier,
): Analyzed {
  const built = buildScopes(source, root);
  if (!built.ok) return built;
  const own = stringWords(source, root);
  const { elsewhere, modules } = facts;
  const words: Words = elsewhere ? { has: (word) => own.has(word) || elsewhere.has(word) } : own;
  freezeHazards(source, root, built.scopes, words, modules, namesKept && !facts.auditHooked);
  const { module } = built.scopes;
  const listing = listingOf(source, root, built.scopes);
  const reachesOwn = [...listing.named].some((name) => mayBeOwn(name, facts.ownModules));
  const listed = facts.listed || listing.own || listing.any || reachesOwn;
  if (listed) for (const variable of module.variables.values()) freezeListed(variable);
  const blind = blindReason(source, root, built.scopes);
  const names = earlier?.interface ?? new Set(module.variables.keys());
  const reads = readsOf(source, root);
  // Code elsewhere may reach a module-level value by a name a string or another module spells,
  // a module that imports this one may call it by its name, and code may list the module's names.
  // A file alone may be imported by any module, tests among them, which may call any name.
  const callers = facts.callers;
  const exposed = (variable: Variable) =>
    variable.scope === module &&
    (listed || words.has(variable.name) || callers === undefined || callers.has(variable.name));
  const merged = (variable: Variable) =>
    variable.scope === module && earlier?.merged.has(variable.name) === true;
  const ownModule = (variable: Variable) => holdsOwnModule(source, facts, variable);
  const definedElsewhere = (name: string) => facts.definedElsewhere?.has(name) === true;
  let recursive: Set<PyNode> | undefined;
  const mayRecurse = (definition: PyNode) => {
    const asks = { exposed, merged, ownModule, definedElsewhere };
    recursive ??= recursiveDefinitions(source, root, built.scopes, asks);
    return recursive.has(definition);
  };
  return {
    ok: true,
    analysis: {
      ...built.scopes,
      blind,
      words,
      facts,
      listed,
      docsRead: facts.docsRead || reads.docs || reads.outside,
      hintsRead: facts.hintsRead || reads.hints || reads.outside,
      isInterface: (name) => names.has(name),
      importable: (name) => !loadedBy(name).some((loaded) => facts.ownModules.has(loaded)),
      mayRecurse,
    },
  };
}
