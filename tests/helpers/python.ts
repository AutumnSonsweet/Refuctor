/**
 * Helpers for the Python tests: the grammar loaded from node_modules, and the local CPython as the
 * judge of what is valid Python. Tests that need CPython are skipped on machines without it.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadPython } from '../../src/engine/python/tree.ts';
import { findPython } from '../../src/verify/python/local.ts';
import { engineWasmPath } from './wasm.ts';

export function loadGrammar(): Promise<void> {
  return loadPython(engineWasmPath);
}

/** The command that runs CPython 3.10 or later here, if there is one. */
export const python = findPython();

/** How long one of these helpers' Python processes may run before it is killed. */
const PYTHON_TIMEOUT_MS = 120_000;

/** The top-level modules of the local CPython's standard library, by file name. */
export function stdlibSources(): { file: string; source: string }[] {
  if (!python) throw new Error('no local CPython');
  const folder = execFileSync(
    python,
    ['-c', "import sysconfig; print(sysconfig.get_paths()['stdlib'])"],
    { encoding: 'utf8', timeout: PYTHON_TIMEOUT_MS },
  ).trim();
  return readdirSync(folder)
    .filter((file) => file.endsWith('.py'))
    .sort()
    .map((file) => ({ file, source: readFileSync(join(folder, file), 'utf8') }));
}

/** Runs a script under the local CPython with JSON in and JSON out. */
function runPython<T>(script: string, input: unknown): T {
  if (!python) throw new Error('no local CPython');
  const run = spawnSync(python, ['-X', 'utf8', '-c', script], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: PYTHON_TIMEOUT_MS,
  });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(run.stderr);
  return JSON.parse(run.stdout) as T;
}

const COMPILE = `
import json, sys, warnings
warnings.simplefilter('ignore')
verdicts = []
for source in json.load(sys.stdin):
    try:
        compile(source, 'snippet.py', 'exec', dont_inherit=True)
        verdicts.append(None)
    except (SyntaxError, ValueError) as error:
        verdicts.append(type(error).__name__ + ': ' + str(error))
print(json.dumps(verdicts))
`;

/** CPython's verdict on each source: undefined when it compiles, else why not. */
export function compileWithPython(sources: readonly string[]): (string | undefined)[] {
  return runPython<(string | null)[]>(COMPILE, sources).map((verdict) => verdict ?? undefined);
}

const SYMTABLE = `
import json, symtable, sys
# Names CPython adds to classes and functions of its own accord.
IMPLICIT = {'__class__', '__classdict__', '__classdictcell__', '__conditional_annotations__'}
def tables(table, out):
    for child in table.get_children():
        kind = str(child.get_type()).rsplit('.', 1)[-1].lower()
        names = sorted(s.get_name() for s in child.get_symbols()
                       if s.is_local() and s.get_name() not in IMPLICIT
                       and not s.get_name().startswith('.'))
        out.append([kind, child.get_name(), child.get_lineno(), names])
        tables(child, out)
    return out
print(json.dumps({
    'inlined': sys.version_info >= (3, 12),
    'modules': [tables(symtable.symtable(source, 'snippet.py', 'exec'), [])
                for source in json.load(sys.stdin)],
}))
`;

/** A scope as CPython's symbol table lists it: kind, name, line and the names local to it. */
export type SymbolTable = [kind: string, name: string, line: number, locals: string[]];

/**
 * The scopes CPython's symbol table finds inside each module. Since CPython 3.12 list, set and
 * dict comprehensions are inlined: they have no table, and their names are local to the scope
 * around them.
 */
export function symbolTables(sources: readonly string[]): {
  inlined: boolean;
  modules: SymbolTable[][];
} {
  return runPython(SYMTABLE, sources);
}

const PRINTED = `
import contextlib, io, json, sys
outputs = []
for source in json.load(sys.stdin):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        try:
            exec(compile(source, 'snippet.py', 'exec', dont_inherit=True), {'__name__': '__main__'})
        except Exception as error:
            print('raised', type(error).__name__)
    outputs.append(out.getvalue())
print(json.dumps(outputs))
`;

/** What each program prints when run as a script, ending with the class of what it raised. */
export function printedBy(sources: readonly string[]): string[] {
  return runPython(PRINTED, sources);
}
