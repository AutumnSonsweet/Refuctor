import type { SourceMode } from '../engine/types.ts';

/** What a parameter looks like, guessed from how the function uses it. */
export type Hint =
  | { t: 'any' }
  | { t: 'number' }
  | { t: 'string' }
  | { t: 'boolean' }
  | { t: 'function' }
  /** Has a length: a string or an array. */
  | { t: 'sized' }
  | { t: 'array'; of: Hint }
  /**
   * Fields read by name. `attributes` when they are read as attributes (`x.name`), not keys
   * (`x['name']`): Python then builds an object with attributes instead of a dict. JavaScript
   * reads both the same way.
   */
  | { t: 'object'; fields: Record<string, Hint>; attributes?: true };

export interface Entry {
  /** Export name for a module, global name for a script. */
  name: string;
  params: Hint[];
}

/** One call with given arguments, from an example's test suite. */
export interface FixedCall {
  call: string;
  args: unknown[];
}

/**
 * How the code loads: as a module, as a classic script at global scope, or as a CommonJS module,
 * with `module`, `exports` and `require` of its own.
 */
export type Loading = SourceMode | 'commonjs';

/** Everything a sandbox needs to exercise the code the same way twice. */
export interface Plan {
  mode: Loading;
  entries: Entry[];
  /** CommonJS called through its top-level functions: it puts none on module.exports in sight. */
  topLevel?: true;
  /** Literals found in the code, used as likely inputs. */
  strings: string[];
  numbers: number[];
  seed: number;
  /** Generated calls per entry. */
  callsPerEntry: number;
  /** Calls from a test suite, run before the generated ones. */
  fixed: FixedCall[];
}

/**
 * Why the code cannot be run to check it. `untranslatable`: TypeScript that stripping its types
 * cannot turn into JavaScript, such as a namespace with values in it. `compiled`: code in a
 * language that has to be compiled to run, which the page does not do (Go). `jsx`: JSX, which
 * has to be compiled to run too. `require`: CommonJS that requires modules, which the page has
 * none of. `node-builtins`: a module that imports Node's own modules, which the page lacks.
 */
export type Unverifiable =
  | 'imports'
  | 'no-entries'
  | 'untranslatable'
  | 'compiled'
  | 'jsx'
  | 'require'
  | 'node-builtins';

export type Survey =
  | {
      ok: true;
      mode: Loading;
      entries: Entry[];
      strings: string[];
      numbers: number[];
      topLevel?: true;
    }
  | { ok: false; reason: Exclude<Unverifiable, 'untranslatable'> }
  /** `construct`: what could not be translated, as the code spells it, such as `namespace`. */
  | { ok: false; reason: 'untranslatable'; construct: string };

/** What one call did. All values are canonical strings. */
export interface CallTrace {
  entry: string;
  args: string;
  result: string;
  logs: string[];
  /** The arguments after the call, to catch changed mutations. */
  after: string;
  /**
   * The host refused the call something it may not do while it is checked, such as writing a
   * file or reaching the network: what it did is not what it would do, so it is not compared.
   */
  refused?: true;
}

export interface Trace {
  loadLogs: string[];
  loadError?: string;
  calls: CallTrace[];
  /** The run was stopped before it finished: `calls` holds the ones that completed. */
  cut?: true;
}

/**
 * One run in a sandbox: finished, or cut short when its time ran out (`trace.cut`), or `stuck`
 * when the code never finished loading, or `died` when the process running it ended in the
 * middle (Python). `ms` counts from the moment the sandbox was ready, loading included: the same
 * span the time budget measures.
 */
export type RunResult =
  | { ok: true; trace: Trace; ms: number }
  | { ok: false; reason: 'stuck' | 'died' };

/**
 * What a process running a plan tells its host, in order: it is ready for the plan, the code
 * loaded, the calls as they finish, one or several to a message, and the end. A host that stops
 * the run early keeps the calls it heard about. `died`: what runs the code is ending before the
 * run is done, as when the code closes its worker or the runner itself fails; the run died.
 */
export type RunMessage =
  | { type: 'ready' }
  | { type: 'loaded'; loadLogs: string[]; loadError: string | undefined }
  | { type: 'called'; calls: CallTrace[] }
  | { type: 'done' }
  | { type: 'died' };
