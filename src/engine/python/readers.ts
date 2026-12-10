/**
 * What code reads of the functions and classes it gets hold of besides calling them: their
 * docstrings and their annotations. A module reads them by the names below, by
 * `inspect.signature`, or by importing a module that does, from the standard library or not.
 * One table, for a file alone and for the modules of a project, any of which may read what the
 * others define (`observe.ts`).
 */
import { STDLIB_MODULES } from './stdlib.ts';
import { importedModules, type PyNode, textOf, walk } from './tree.ts';

/** What a module may read of what it is handed. */
export interface Reads {
  readonly docs: boolean;
  readonly hints: boolean;
}

/**
 * What a module may read, and whether it imports a module the standard library does not have,
 * its own package's included, unless told it is the program's own (`readsOf`), which could read
 * anything the module hands it.
 */
export interface ModuleReads extends Reads {
  readonly outside: boolean;
}

const DOCS: Reads = { docs: true, hints: false };
const HINTS: Reads = { docs: false, hints: true };
const BOTH: Reads = { docs: true, hints: true };

/** Names that read the docstrings or annotations of whatever they are given. */
const NAMES = new Map<string, Reads>([
  ['__doc__', DOCS],
  ['getdoc', DOCS],
  ['__annotations__', HINTS],
  ['__annotate__', HINTS],
  ['get_type_hints', HINTS],
  ['get_annotations', HINTS],
  ['getfullargspec', HINTS],
  // Registers each function by the annotation of its first parameter.
  ['singledispatch', HINTS],
  ['singledispatchmethod', HINTS],
  ['dataclass', HINTS],
  // Prints docstrings and signatures.
  ['help', BOTH],
]);

/**
 * Modules that read docstrings or annotations: of the standard library, to run them (doctest), to
 * print them (pydoc, and unittest as a test's description) or to build classes (dataclasses);
 * and libraries that read those of the functions and classes handed to them, which may come
 * from any module of the project.
 */
const MODULES = new Map<string, Reads>([
  ['doctest', DOCS],
  ['unittest', DOCS],
  ['pydoc', BOTH],
  ['dataclasses', HINTS],
  ['annotationlib', HINTS],
  ...[
    // Command lines: options from signatures and annotations, help from docstrings.
    'click', // a command's help is its function's docstring
    'typer', // options and their types from annotations, help from docstrings
    'fire', // commands from signatures, help from docstrings
    'argh',
    'plac',
    'defopt',
    'clize',
    'cyclopts',
    'tyro',
    'jsonargparse',
    'simple_parsing',
    'invoke', // a task's help is its docstring
    'fabric',
    // Flask's own commands are click's; these build API documents from views' docstrings.
    'flask',
    'flasgger',
    'flask_restx',
    'flask_smorest',
    'apiflask',
    'apispec',
    // Web and API frameworks: parameters checked by annotation, API documents from docstrings.
    'fastapi',
    'ninja',
    'litestar',
    'sanic_ext',
    'strawberry',
    // Data and validation: fields and conversions from annotations.
    'pydantic',
    'attr',
    'attrs',
    'cattrs',
    'marshmallow',
    'marshmallow_dataclass',
    'msgspec',
    'dataclasses_json',
    'apischema',
    'sqlmodel',
    // Checks at run time, test data and injection, by annotation.
    'typeguard',
    'beartype',
    'hypothesis',
    'injector',
    'dependency_injector',
  ].map((library): [string, Reads] => [library, BOTH]),
]);

const isImport = (node: PyNode) =>
  node.type === 'import_statement' || node.type === 'import_from_statement';

/** `inspect.signature`, or `from inspect import signature`: both read annotations. */
function readsSignature(source: string, node: PyNode): boolean {
  if (node.type === 'attribute')
    return textOf(source, node).replace(/\s/g, '') === 'inspect.signature';
  return (
    node.type === 'import_from_statement' &&
    /^from\s+inspect\s+import\b[\s\S]*\bsignature\b/.test(textOf(source, node))
  );
}

/**
 * What one node reads: a name of the table anywhere but as a keyword argument's
 * (`add_argument(help=...)`), `inspect.signature`, or an import of a module that reads.
 */
function readsAt(source: string, node: PyNode): Reads | undefined {
  if (node.type === 'identifier') {
    const keyword = node.parent?.type === 'keyword_argument' && node.field === 'name';
    return keyword ? undefined : NAMES.get(textOf(source, node));
  }
  if (readsSignature(source, node)) return HINTS;
  if (!isImport(node)) return undefined;
  const reads = importedModules(source, node).flatMap((module) => MODULES.get(module) ?? []);
  return { docs: reads.some((r) => r.docs), hints: reads.some((r) => r.hints) };
}

/**
 * What a module reads of the functions and classes it gets hold of (`ModuleReads`). `own`: whether
 * a module it imports, by its top name, or `.` for its own package, is one of the program's.
 */
export function readsOf(
  source: string,
  root: PyNode,
  own: (module: string) => boolean = () => false,
): ModuleReads {
  let docs = false;
  let hints = false;
  let outside = false;
  walk(root, (node) => {
    const reads = readsAt(source, node);
    docs ||= reads?.docs === true;
    hints ||= reads?.hints === true;
    if (isImport(node))
      outside ||= importedModules(source, node).some(
        (module) => !STDLIB_MODULES.has(module) && !own(module),
      );
  });
  return { docs, hints, outside };
}
