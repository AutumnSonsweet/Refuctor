/**
 * Code that lists the names a module has, which would see every name the transforms add to it
 * and every new name they give: `vars(handlers)`, `dir(handlers)`, `inspect.getmembers(handlers)`
 * and `handlers.__dict__` in another module, or the module handed on as a value, which whatever
 * gets it may list; `globals()`, or `vars()` and `dir()` at the top of the module itself, or a
 * doctest or pydoc it imports, which go through what it defines; and `sys.modules`, under any
 * name, `sys` handed on, `importlib.import_module` and `__import__`, which reach any module at
 * all, but the one named when the name is written out, `__main__`, whichever module runs as the
 * script, and a function's `__globals__` or a frame's `f_globals` and `f_locals`, the names of
 * whichever module it comes from.
 */
import { type Binding, nameOf, type Scopes, type Variable } from './scopes.ts';
import { STDLIB_MODULES } from './stdlib.ts';
import {
  fieldOf,
  importedModules,
  literalText,
  namedChildren,
  type PyNode,
  textOf,
  walk,
} from './tree.ts';

/** What a module may list. */
export interface Listing {
  /** Any module's names, its own among them. */
  readonly any: boolean;
  /** Its own names. */
  readonly own: boolean;
  /** The modules of the project it lists or hands on (see `listingOf`). */
  readonly modules: ReadonlySet<string>;
  /**
   * The modules it reaches by a name written out, `__import__("pydoc")` or
   * `import_module("shop.handlers")`, as an import would, and may hand on (`mayBeOwn`).
   */
  readonly named: ReadonlySet<string>;
}

/**
 * The module of the project an import binding holds, with the attributes read after it, as a
 * name it imports by: undefined when it holds none.
 */
export type ModuleOf = (binding: Binding, attributes: readonly string[]) => string | undefined;

/** Modules that go through the names of the module that imports them. */
const LISTING_MODULES = new Set(['doctest', 'pydoc']);
/** Names that reach a module by its name, at run time. */
const ANY_MODULE = new Set(['import_module', '__import__']);
/** Attributes that hold the names of a module, whichever one the function or frame comes from. */
const GLOBALS = new Set(['__globals__', 'f_globals', 'f_locals']);
/** A module's name, as an import spells it. */
const MODULE_NAME = /^[\p{ID_Start}_][\p{ID_Continue}]*(?:\.[\p{ID_Start}_][\p{ID_Continue}]*)*$/u;

/**
 * Whether a module reached by its name may be one of the program's own, by what an import of it
 * finds: one outside the standard library may, `__main__` among them, and so may one the
 * program's own modules stand in for (`ModuleFacts.ownModules`).
 */
export function mayBeOwn(name: string, ownModules: ReadonlySet<string>): boolean {
  const top = name.split('.')[0] as string;
  return !STDLIB_MODULES.has(top) || ownModules.has(top);
}

const isImport = (node: PyNode) =>
  node.type === 'import_statement' || node.type === 'import_from_statement';

/** Whether a node is inside a function, lambda or class, whose code is not the module's own. */
function inDefinition(node: PyNode): boolean {
  for (let at = node.parent; at; at = at.parent)
    if (['function_definition', 'lambda', 'class_definition'].includes(at.type)) return true;
  return false;
}

/** Whether a node is `sys.modules`, or the `modules` that `from sys import modules` takes. */
function isSysModules(source: string, node: PyNode): boolean {
  if (node.type === 'attribute') {
    const object = fieldOf(node, 'object');
    const attribute = fieldOf(node, 'attribute');
    return (
      object?.type === 'identifier' &&
      textOf(source, object) === 'sys' &&
      attribute !== undefined &&
      textOf(source, attribute) === 'modules'
    );
  }
  if (node.type !== 'import_from_statement') return false;
  const module = fieldOf(node, 'module_name');
  if (!module || textOf(source, module) !== 'sys') return false;
  return node.children.some((child) => {
    const name = child.type === 'aliased_import' ? fieldOf(child, 'name') : child;
    return child.field === 'name' && name !== undefined && textOf(source, name) === 'modules';
  });
}

/** Whether an import binding holds `sys`: `import sys`, or `import sys as system`. */
function importsSys(source: string, binding: Binding): boolean {
  const parent = binding.node.parent;
  const aliased = parent?.type === 'aliased_import';
  const statement = aliased ? parent.parent : parent?.parent;
  const dotted = aliased ? fieldOf(parent, 'name') : parent;
  return (
    binding.kind === 'import' &&
    statement?.type === 'import_statement' &&
    dotted !== undefined &&
    textOf(source, dotted).replace(/\s/g, '') === 'sys'
  );
}

/** What reaches the modules sys has loaded: `modules`, and what reads any attribute by name. */
const SYS_REACH = new Set(['modules', '__dict__', '__getattribute__']);
/** Calls that look at an attribute of what they get, and hand it nothing. */
const ATTRIBUTE_CALLS = new Set(['hasattr', 'setattr', 'delattr']);
/** Where a value is only compared or tested. */
const PASSING = new Set([
  'comparison_operator',
  'not_operator',
  'global_statement',
  'nonlocal_statement',
]);
/** Statements whose condition is only tested. */
const CONDITIONS = new Set(['if_statement', 'elif_clause', 'while_statement']);

/** The name `name = other` sets a name to, for the identifier it binds. */
function aliasOf(node: PyNode): PyNode | undefined {
  const assignment = node.parent;
  if (assignment?.type !== 'assignment' || fieldOf(assignment, 'left') !== node) return undefined;
  const value = fieldOf(assignment, 'right');
  return node.type === 'identifier' && value?.type === 'identifier' ? value : undefined;
}

/**
 * Whether a node is the first argument of `hasattr` and such, or of `getattr` with a name
 * written out that is none of `SYS_REACH`, in the arguments given.
 */
function looksAtAttribute(source: string, args: PyNode, node: PyNode): boolean {
  const call = args.type === 'argument_list' ? args.parent : undefined;
  const callee = call?.type === 'call' ? fieldOf(call, 'function') : undefined;
  const [first, second, ...rest] = namedChildren(args);
  const called = callee !== undefined && first === node ? textOf(source, callee) : undefined;
  if (called && ATTRIBUTE_CALLS.has(called)) return true;
  const name =
    called === 'getattr' && second && rest.length < 2 ? literalText(source, second) : undefined;
  return name !== undefined && !SYS_REACH.has(name);
}

/**
 * Whether a node reads the names of a module by `f.__globals__`, or `getattr(f, "__globals__")`,
 * but for one name written out, which lists nothing (`readsOneName`).
 */
function readsGlobals(source: string, node: PyNode, imported: ReadonlySet<string>): boolean {
  const attribute = node.type === 'attribute' ? fieldOf(node, 'attribute') : undefined;
  if (attribute)
    return GLOBALS.has(textOf(source, attribute)) && !readsOneName(source, node, imported);
  return node.type === 'string' && GLOBALS.has(literalText(source, node) ?? '');
}

/**
 * Whether a module's names may hold a module by the name: one an import binds here, and in
 * another module any but a special name, `__builtins__` but for that, whose `__import__` imports
 * any module.
 */
function mayHoldModule(name: string, imported: ReadonlySet<string>): boolean {
  return name === '__builtins__' || !/^__\w+__$/u.test(name) || imported.has(name);
}

/**
 * Whether code reads one name written out of the mapping a node holds, and that gives it no
 * module (`mayHoldModule`): `g["__name__"]`, `g.get("__name__")`, or whether it has one, `"x" in
 * g`. A string names it, so it keeps its name as it is.
 */
function readsOneName(source: string, node: PyNode, imported: ReadonlySet<string>): boolean {
  const parent = node.parent;
  if (!parent) return false;
  const [first, second, ...rest] = namedChildren(parent);
  const written = (at: PyNode | undefined) => (at ? literalText(source, at) : undefined);
  const noModule = (at: PyNode | undefined) => {
    const name = written(at);
    return name !== undefined && !mayHoldModule(name, imported);
  };
  if (parent.type === 'subscript') return first === node && noModule(second) && rest.length === 0;
  if (parent.type === 'comparison_operator') {
    const operator = first ? source.slice(first.end, node.start).trim() : '';
    return second === node && written(first) !== undefined && /^(?:not\s+)?in$/.test(operator);
  }
  const call = parent.parent;
  const get = parent.type === 'attribute' && textOf(source, fieldOf(parent, 'attribute') ?? parent);
  if (get !== 'get' || call?.type !== 'call' || fieldOf(call, 'function') !== parent) return false;
  const args = fieldOf(call, 'arguments');
  return args !== undefined && noModule(namedChildren(args)[0]);
}

/** Walks a module once for what it lists. */
class Lister {
  any = false;
  own = false;
  readonly modules = new Set<string>();
  readonly named = new Set<string>();
  private readonly unbound: ReadonlySet<PyNode>;
  private readonly bindings = new Set<PyNode>();
  /** The names imports bind here. */
  private readonly imported = new Set<string>();
  private readonly source: string;
  private readonly scopes: Scopes;
  private readonly moduleOf: ModuleOf | undefined;

  constructor(source: string, scopes: Scopes, moduleOf: ModuleOf | undefined) {
    this.source = source;
    this.scopes = scopes;
    this.moduleOf = moduleOf;
    this.unbound = new Set(scopes.unbound);
    for (const scope of scopes.all)
      for (const variable of scope.variables.values())
        for (const binding of variable.bindings) {
          this.bindings.add(binding.node);
          if (binding.kind === 'import') this.imported.add(variable.name);
        }
  }

  visit(node: PyNode): void {
    const { source } = this;
    if (isSysModules(source, node) || readsGlobals(source, node, this.imported)) this.any = true;
    if (isImport(node)) {
      const modules = importedModules(source, node);
      this.own ||= modules.some((module) => LISTING_MODULES.has(module));
      // `__main__` is whichever module runs as the script.
      this.any ||= modules.includes('__main__');
      return;
    }
    if (node.type === 'identifier') {
      const name = textOf(source, node);
      if (ANY_MODULE.has(name)) this.reach(node);
      if (this.unbound.has(node)) this.own ||= this.listsItself(node, name);
      else this.any ||= this.handsOnSys(node);
    }
    if (this.moduleOf && (node.type === 'identifier' || node.type === 'attribute')) this.held(node);
  }

  /**
   * A use of `__import__` or `import_module`: a call with nothing but a module's name written out
   * reaches that module (`named`), and imports a doctest or pydoc as an import would; any other may
   * reach any module, and so may one that gets `sys`, for its `modules`, or `__main__`, whichever
   * module runs as the script. `from importlib import
   * import_module` binds it by the same name, and each use is looked at.
   */
  private reach(node: PyNode): void {
    const parent = node.parent;
    if (parent?.type === 'dotted_name' && parent.parent && isImport(parent.parent)) return;
    const callee =
      parent?.type === 'attribute' && fieldOf(parent, 'attribute') === node ? parent : node;
    const call = callee.parent;
    const called = call?.type === 'call' && fieldOf(call, 'function') === callee;
    const args = called ? fieldOf(call, 'arguments') : undefined;
    const [only, ...rest] = args ? namedChildren(args).filter((a) => a.type !== 'comment') : [];
    const name = only && rest.length === 0 ? literalText(this.source, only) : undefined;
    const top = name?.split('.')[0];
    if (name === undefined || top === 'sys' || top === '__main__' || !MODULE_NAME.test(name)) {
      this.any = true;
      return;
    }
    this.named.add(name);
    this.own ||= LISTING_MODULES.has(top as string);
  }

  /**
   * A use of `sys` under any name that may reach its `modules`: reading it, or handing `sys` on,
   * but for `getattr(sys, "argv")` and such, with another name written out.
   */
  private handsOnSys(node: PyNode): boolean {
    const variable = this.bindings.has(node) ? undefined : this.scopes.variableAt.get(node);
    return variable !== undefined && this.holdsSys(variable, new Set()) && !this.passesOver(node);
  }

  /** Whether a variable holds `sys`: imported as it, or set to a name that holds it. */
  private holdsSys(variable: Variable, seen: Set<Variable>): boolean {
    if (seen.has(variable)) return false;
    seen.add(variable);
    return variable.bindings.some((binding) => {
      if (importsSys(this.source, binding)) return true;
      const value = binding.plain ? aliasOf(binding.node) : undefined;
      const held = value ? this.scopes.variableAt.get(value) : undefined;
      return held !== undefined && this.holdsSys(held, seen);
    });
  }

  /**
   * Whether a use of `sys` gives nothing a way to its `modules`: reading another attribute but
   * `__dict__` and `__getattribute__` (`SYS_REACH`), by name or by `getattr(sys, "argv")`,
   * `hasattr` and such, comparing or testing it, or giving it another name, whose uses are looked
   * at the same way.
   */
  private passesOver(node: PyNode): boolean {
    const { source } = this;
    const parent = node.parent;
    if (!parent) return false;
    if (parent.type === 'attribute' && fieldOf(parent, 'object') === node)
      return !SYS_REACH.has(textOf(source, fieldOf(parent, 'attribute') ?? parent));
    if (PASSING.has(parent.type) || aliasOf(fieldOf(parent, 'left') ?? parent) === node)
      return true;
    if (CONDITIONS.has(parent.type)) return node.field === 'condition';
    return looksAtAttribute(source, parent, node);
  }

  /** `globals()` anywhere, or `vars()` and `dir()` at the top of the module. */
  private listsItself(node: PyNode, name: string): boolean {
    if (name === 'globals') return true;
    if (name !== 'vars' && name !== 'dir') return false;
    const call = node.parent;
    if (call?.type !== 'call' || fieldOf(call, 'function') !== node) return false;
    const args = fieldOf(call, 'arguments');
    const bare = !args || namedChildren(args).every((arg) => arg.type === 'comment');
    return bare && !inDefinition(node);
  }

  /**
   * A module of the project the node holds, when the code hands it on as a value or reads its
   * `__dict__`: anything but reading one of its attributes.
   */
  private held(node: PyNode): void {
    const parent = node.parent;
    if (parent?.type === 'attribute' && fieldOf(parent, 'attribute') === node) return;
    // `m.__dict__` is a dict, found by way of m.
    if (this.isDict(node)) return;
    const dict = parent?.type === 'attribute' && fieldOf(parent, 'object') === node;
    if (dict && !this.isDict(parent)) return;
    const module = this.moduleAt(node);
    if (module) this.modules.add(module);
  }

  private isDict(node: PyNode): boolean {
    const attribute = node.type === 'attribute' ? fieldOf(node, 'attribute') : undefined;
    return attribute !== undefined && textOf(this.source, attribute) === '__dict__';
  }

  private moduleAt(node: PyNode): string | undefined {
    const attributes: string[] = [];
    let head: PyNode | undefined = node;
    while (head?.type === 'attribute') {
      const attribute = fieldOf(head, 'attribute');
      if (!attribute) return undefined;
      attributes.unshift(nameOf(this.source, attribute));
      head = fieldOf(head, 'object');
    }
    if (head?.type !== 'identifier' || this.bindings.has(head)) return undefined;
    const variable = this.scopes.variableAt.get(head);
    for (const binding of variable?.bindings ?? []) {
      const module = binding.kind === 'import' ? this.moduleOf?.(binding, attributes) : undefined;
      if (module) return module;
    }
    return undefined;
  }
}

/**
 * What a module lists (`Listing`). `moduleOf`: the module of the project an import binding
 * holds, in a project; without it, no module of the project is told apart.
 */
export function listingOf(
  source: string,
  root: PyNode,
  scopes: Scopes,
  moduleOf?: ModuleOf,
): Listing {
  const lister = new Lister(source, scopes, moduleOf);
  walk(root, (node) => lister.visit(node));
  return { any: lister.any, own: lister.own, modules: lister.modules, named: lister.named };
}
