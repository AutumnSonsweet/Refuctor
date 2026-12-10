/**
 * Whether a module changes where imports look in a way the engine cannot follow. Putting a
 * folder on `sys.path` is no such change when the folder is one imports already look in, the
 * project's own or an import root, and reading the code tells which it is: a conftest.py's
 * `sys.path.insert(0, str(Path(__file__).parent.parent / "src"))`, a script's
 * `sys.path.append(os.path.join(os.path.dirname(__file__), ".."))`, or `"src"` written out,
 * taken from the project's folder, where the command runs.
 *
 * Any other change is: a folder worked out some way this does not follow, one outside the
 * project or in it but imported from nowhere else, `sys.path` replaced or taken from,
 * `sys.meta_path` or `sys.path_hooks` changed at all, or `site.addsitedir`.
 */
import { type Binding, buildScopes } from './scopes.ts';
import { fieldOf, literalText, namedChildren, type PyNode, textOf, walk } from './tree.ts';

/** The lists Python finds modules by. */
const SEARCH_LISTS = new Set(['sys.path', 'sys.meta_path', 'sys.path_hooks']);
/** The methods that change a list where it is. */
const CHANGES = new Set([
  'insert',
  'append',
  'extend',
  'remove',
  'clear',
  'pop',
  'reverse',
  'sort',
]);
/** The classes of pathlib that make a path. */
const PATH_CLASSES = new Set(
  ['Path', 'PurePath', 'PosixPath', 'WindowsPath', 'PurePosixPath', 'PureWindowsPath'].map(
    (name) => `pathlib.${name}`,
  ),
);
/** Where a value is followed by way of the names it is assigned to, at most. */
const DEPTH = 12;
/** A path from the root of a file system, or the user's home. */
const ABSOLUTE = /^(?:[\\/]|[A-Za-z]:|~)/;

/** A path as the code has it: a string it wrote, or a place in the project, by its parts. */
type PathValue = { text: string } | { parts: readonly string[] };

/** The parts the segments of a path lead to from `parts`; undefined above the project. */
function follow(parts: readonly string[], text: string): string[] | undefined {
  const out = [...parts];
  for (const segment of text.split(/[\\/]+/)) {
    if (segment === '' || segment === '.') continue;
    if (segment !== '..') out.push(segment);
    else if (out.pop() === undefined) return undefined;
  }
  return out;
}

/** The place a path is in the project, a relative one taken from the project's folder. */
function placeOf(value: PathValue | undefined): string[] | undefined {
  if (!value) return undefined;
  if ('parts' in value) return [...value.parts];
  return ABSOLUTE.test(value.text) ? undefined : follow([], value.text);
}

const placed = (value: PathValue | undefined): PathValue | undefined => {
  const parts = placeOf(value);
  return parts ? { parts } : undefined;
};

/** The folder `times` levels up from a path, as `dirname` or `.parent` gives it. */
function up(value: PathValue | undefined, times: number): PathValue | undefined {
  const parts = placeOf(value);
  return parts && parts.length >= times
    ? { parts: parts.slice(0, parts.length - times) }
    : undefined;
}

/** Paths joined, as `os.path.join` and `/` join them; undefined when a later one is absolute. */
function joined(values: readonly (PathValue | undefined)[]): PathValue | undefined {
  const [first, ...rest] = values;
  let value = first;
  for (const next of rest) {
    if (!value || !next) return undefined;
    if ('parts' in next) value = next;
    else if (ABSOLUTE.test(next.text)) return undefined;
    else if ('text' in value)
      value = { text: value.text ? `${value.text}/${next.text}` : next.text };
    else {
      const parts = follow(value.parts, next.text);
      value = parts ? { parts } : undefined;
    }
  }
  return value;
}

/** What each name an import binds stands for: `osp` for `os.path`, `Path` for `pathlib.Path`. */
function importAliases(source: string, root: PyNode): Map<string, string> {
  const aliases = new Map<string, string>();
  const plain = (node: PyNode) => textOf(source, node).replace(/\s/g, '');
  walk(root, (node) => {
    if (node.type === 'import_statement') moduleAliases(node, plain, aliases);
    else if (node.type === 'import_from_statement') nameAliases(node, plain, aliases);
  });
  return aliases;
}

/** `import a.b` binds `a` to `a`, and `import a.b as x` binds `x` to `a.b`. */
function moduleAliases(
  node: PyNode,
  plain: (node: PyNode) => string,
  aliases: Map<string, string>,
): void {
  for (const name of node.children.filter((c) => c.field === 'name')) {
    const alias = name.type === 'aliased_import' ? fieldOf(name, 'alias') : undefined;
    const dotted = name.type === 'aliased_import' ? fieldOf(name, 'name') : name;
    if (!dotted) continue;
    const first = plain(dotted).split('.')[0] as string;
    if (alias) aliases.set(plain(alias), plain(dotted));
    else aliases.set(first, first);
  }
}

/** `from a import b` binds `b` to `a.b`, and `from a import b as x` binds `x` to it. */
function nameAliases(
  node: PyNode,
  plain: (node: PyNode) => string,
  aliases: Map<string, string>,
): void {
  const module = fieldOf(node, 'module_name');
  if (module?.type !== 'dotted_name') return;
  for (const name of node.children.filter((c) => c.field === 'name')) {
    const alias = name.type === 'aliased_import' ? fieldOf(name, 'alias') : name;
    const taken = name.type === 'aliased_import' ? fieldOf(name, 'name') : name;
    if (alias && taken) aliases.set(plain(alias), `${plain(module)}.${plain(taken)}`);
  }
}

/**
 * The value of each name the module binds once, by `name = value`, and by no other means: in no
 * other scope either, and declared global or nonlocal nowhere, as the name is followed by its
 * spelling wherever it is read. None when the module's scopes cannot be told.
 */
function onlyValues(source: string, root: PyNode): Map<string, PyNode> {
  const values = new Map<string, PyNode>();
  const built = buildScopes(source, root);
  if (!built.ok) return values;
  const bindings = new Map<string, Binding[]>();
  const declared = new Set<string>();
  for (const scope of built.scopes.all) {
    for (const variable of scope.variables.values()) {
      const { name } = variable;
      const list = bindings.get(name);
      if (list) for (const binding of variable.bindings) list.push(binding);
      else bindings.set(name, [...variable.bindings]);
      if (variable.occurrences.some((node) => DECLARATIONS.has(node.parent?.type ?? '')))
        declared.add(name);
    }
  }
  for (const [name, [only, ...more]] of bindings) {
    const value = only?.plain && only.node.parent ? fieldOf(only.node.parent, 'right') : undefined;
    if (value && more.length === 0 && !declared.has(name)) values.set(name, value);
  }
  return values;
}

/** Statements that hand a name to another scope. */
const DECLARATIONS = new Set(['global_statement', 'nonlocal_statement']);

/**
 * Why the module changes where imports look in a way the engine cannot follow, if it does.
 * `path` is the module's path in the project; `known`, the folders imports look in already,
 * `''` for the project's own.
 */
export function searchPathChange(
  source: string,
  root: PyNode,
  path: string,
  known: ReadonlySet<string>,
): string | undefined {
  const aliases = importAliases(source, root);
  let values: Map<string, PyNode> | undefined;
  const plain = (node: PyNode | undefined) => (node ? textOf(source, node) : '');

  /** The dotted name a name or an attribute stands for, its first part as imports bind it. */
  const qualified = (node: PyNode | undefined): string | undefined => {
    if (node?.type === 'identifier') return aliases.get(plain(node)) ?? plain(node);
    if (node?.type !== 'attribute') return undefined;
    const object = qualified(fieldOf(node, 'object'));
    const attribute = fieldOf(node, 'attribute');
    return object && attribute ? `${object}.${plain(attribute)}` : undefined;
  };

  /** The arguments of a call when they are all plain, by position. */
  const argumentsOf = (call: PyNode): PyNode[] | undefined => {
    const list = fieldOf(call, 'arguments');
    if (list?.type !== 'argument_list') return undefined;
    const args = namedChildren(list).filter((c) => c.type !== 'comment');
    return args.some((a) => a.type === 'keyword_argument' || a.type.endsWith('splat'))
      ? undefined
      : args;
  };

  const pathOf = (node: PyNode | undefined, depth: number): PathValue | undefined => {
    if (!node || depth > DEPTH) return undefined;
    const next = (child: PyNode | undefined) => pathOf(child, depth + 1);
    switch (node.type) {
      case 'string': {
        const text = literalText(source, node);
        return text === undefined ? undefined : { text };
      }
      case 'parenthesized_expression':
        return next(namedChildren(node)[0]);
      case 'identifier': {
        if (plain(node) === '__file__') return { parts: path.split('/') };
        values ??= onlyValues(source, root);
        return next(values.get(plain(node)));
      }
      case 'attribute':
        return plain(fieldOf(node, 'attribute')) === 'parent'
          ? up(next(fieldOf(node, 'object')), 1)
          : undefined;
      case 'subscript':
        return parentsValue(node, depth);
      case 'binary_operator':
        return operatorValue(node, depth);
      case 'call':
        return callValue(node, depth);
      default:
        return undefined;
    }
  };

  /** `p.parents[1]`, two folders up. */
  const parentsValue = (node: PyNode, depth: number): PathValue | undefined => {
    const parents = fieldOf(node, 'value');
    const [index, ...more] = node.children.filter((c) => c.field === 'subscript');
    if (parents?.type !== 'attribute' || plain(fieldOf(parents, 'attribute')) !== 'parents')
      return undefined;
    if (index?.type !== 'integer' || more.length > 0) return undefined;
    return up(pathOf(fieldOf(parents, 'object'), depth + 1), Number(plain(index)) + 1);
  };

  /** Paths joined by `/`, or strings by `+`. */
  const operatorValue = (node: PyNode, depth: number): PathValue | undefined => {
    const operator = plain(fieldOf(node, 'operator'));
    const left = pathOf(fieldOf(node, 'left'), depth + 1);
    const right = pathOf(fieldOf(node, 'right'), depth + 1);
    if (operator === '/') return joined([left, right]);
    if (operator !== '+' || !left || !right || !('text' in right)) return undefined;
    if ('text' in left) return { text: left.text + right.text };
    // A folder as os.path gives it, and more of the path after a separator.
    return /^[\\/]/.test(right.text) ? joined([left, { text: right.text.slice(1) }]) : undefined;
  };

  const callValue = (call: PyNode, depth: number): PathValue | undefined => {
    const callee = fieldOf(call, 'function');
    const args = argumentsOf(call);
    if (!callee || !args) return undefined;
    const all = () => args.map((arg) => pathOf(arg, depth + 1));
    const one = () => (args.length === 1 ? pathOf(args[0], depth + 1) : undefined);
    const name = qualified(callee);
    if (name && PATH_CLASSES.has(name)) return args.length === 0 ? { parts: [] } : joined(all());
    switch (name) {
      case 'os.path.dirname':
        return up(one(), 1);
      case 'os.path.abspath':
      case 'os.path.realpath':
        return placed(one());
      case 'os.path.normpath':
      case 'os.fspath':
      case 'str':
        return one();
      case 'os.path.join':
        return joined(all());
      case 'os.getcwd':
      case 'pathlib.Path.cwd':
        return args.length === 0 ? { parts: [] } : undefined;
    }
    if (callee.type !== 'attribute') return undefined;
    const method = plain(fieldOf(callee, 'attribute'));
    const object = () => pathOf(fieldOf(callee, 'object'), depth + 1);
    if ((method === 'resolve' || method === 'absolute') && args.length === 0)
      return placed(object());
    if (method === 'as_posix' && args.length === 0) return object();
    if (method === 'joinpath') return joined([object(), ...all()]);
    return undefined;
  };

  /** The folders a change of `sys.path` adds, when it only adds them and reading tells which. */
  const added = (method: string, call: PyNode): string[] | undefined => {
    const args = argumentsOf(call);
    const items =
      method === 'insert' && args?.length === 2
        ? [args[1]]
        : method === 'append' && args?.length === 1
          ? args
          : method === 'extend' &&
              args?.length === 1 &&
              /^(?:list|tuple)$/.test(args[0]?.type ?? '')
            ? namedChildren(args[0] as PyNode)
            : undefined;
    const folders = items?.map((item) => placeOf(pathOf(item, 0))?.join('/'));
    return folders?.every((f) => f !== undefined) ? (folders as string[]) : undefined;
  };

  /** Whether an assignment or a `del` writes to one of the lists, or replaces it. */
  const writesList = (target: PyNode | undefined) => {
    let writes = false;
    if (target)
      walk(target, (node) => {
        const list = node.type === 'subscript' ? fieldOf(node, 'value') : node;
        if (list?.type === 'attribute' && SEARCH_LISTS.has(qualified(list) ?? '')) writes = true;
      });
    return writes;
  };

  /** Whether a call changes one of the lists, other than by adding folders imports know. */
  const callChanges = (call: PyNode): boolean => {
    const callee = fieldOf(call, 'function');
    if (!callee) return false;
    if (/(?:^|\.)addsitedir$/.test(plain(callee).replace(/\s/g, ''))) return true;
    if (callee.type !== 'attribute') return false;
    const list = qualified(fieldOf(callee, 'object'));
    const method = plain(fieldOf(callee, 'attribute'));
    if (!list || !SEARCH_LISTS.has(list) || !CHANGES.has(method)) return false;
    const folders = list === 'sys.path' ? added(method, call) : undefined;
    return !folders?.every((folder) => known.has(folder));
  };

  let changed = false;
  walk(root, (node) => {
    if (changed) return;
    if (node.type === 'call') changed = callChanges(node);
    else if (node.type === 'assignment' || node.type === 'augmented_assignment')
      changed = writesList(fieldOf(node, 'left'));
    else if (node.type === 'delete_statement') changed = writesList(node);
  });
  return changed ? 'changes where imports look' : undefined;
}
