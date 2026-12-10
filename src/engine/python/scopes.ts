/**
 * Python scopes the way CPython's symbol table sees them: which names each scope binds, and which
 * variable every identifier in the file names.
 *
 * - Modules, functions, lambdas, classes and comprehensions are scopes. A name bound anywhere in
 *   a function is local to all of it, unless the function declares it global or nonlocal.
 * - A free name looks outwards through the functions around it, skipping class bodies, then at
 *   the module. Names bound nowhere are builtins and belong to no variable here.
 * - Defaults, annotations, decorators and base classes are evaluated outside the scope they
 *   belong to, and so is a comprehension's first iterable.
 * - A walrus in a comprehension binds in the function or module around it.
 *
 * Identifiers that are not variables (attribute names, keyword arguments, the paths in imports)
 * belong to none. Names are compared after NFKC normalization, as CPython compares them.
 *
 * The few errors CPython's symbol table raises are reported, so an edit that causes one is
 * caught: a nonlocal with nothing to bind to, a declaration after use, a parameter declared
 * global, a duplicate parameter, a star import inside a function.
 */
import type { SyntaxProblem } from '../types.ts';
import { fieldOf, namedChildren, type PyNode, positionOf, textOf } from './tree.ts';

type ScopeKind = 'module' | 'function' | 'lambda' | 'class' | 'comprehension';
type BindingKind = 'parameter' | 'function' | 'class' | 'import' | 'assignment' | 'delete';
type ParameterKind = 'positional-only' | 'positional' | 'keyword-only' | 'args' | 'kwargs';

export interface Binding {
  /** The identifier that binds. */
  readonly node: PyNode;
  readonly kind: BindingKind;
  /** The function or class definition a `def` or `class` binds. */
  readonly definition?: PyNode;
  /** How a parameter can be passed, and whether it comes first in its list. */
  readonly parameter?: { readonly kind: ParameterKind; readonly first: boolean };
  /** Set on `name = value` and `name: T = value`, where the name alone is the target. */
  readonly plain?: true;
}

export interface Variable {
  readonly name: string;
  readonly scope: Scope;
  /** Where it is bound, in source order. Empty for a global declared but never bound here. */
  readonly bindings: Binding[];
  /** Every identifier that names it: bindings, uses and global or nonlocal declarations. */
  readonly occurrences: PyNode[];
  /** Why it must keep its name and be left as it is, if it must: no transform touches it. */
  fixed: string | undefined;
  /**
   * Set on a function whose name the code may read, when a rename can put the name back where
   * Python keeps it (`transforms/keep-names.ts`): the renames may touch it, and clone-functions
   * may copy it, as the copies get its name; nothing else. Never set where `fixed` is.
   */
  nameRead?: true;
}

export interface Scope {
  readonly kind: ScopeKind;
  /** The module, definition, lambda or comprehension. */
  readonly node: PyNode;
  readonly parent: Scope | undefined;
  readonly children: Scope[];
  /** The variables that live here, by name. */
  readonly variables: Map<string, Variable>;
}

export interface Scopes {
  readonly module: Scope;
  /** Every scope, each before the scopes inside it. */
  readonly all: readonly Scope[];
  /** The variable each identifier names, for identifiers that name one. */
  readonly variableAt: ReadonlyMap<PyNode, Variable>;
  /** Identifiers that read a name no variable here binds: builtins, or names nothing defines. */
  readonly unbound: readonly PyNode[];
}

export type ScopesOutcome = { ok: true; scopes: Scopes } | { ok: false; error: SyntaxProblem };

/** An identifier as the scope it stands in sees it. */
interface Site {
  readonly node: PyNode;
  readonly name: string;
  readonly role: 'bind' | 'use' | 'global' | 'nonlocal';
  readonly binding?: Binding;
}

/** What a scope's own code says, before names are followed between scopes. */
interface Collected {
  readonly sites: Site[];
  readonly bound: Set<string>;
  readonly globals: Set<string>;
  readonly nonlocals: Set<string>;
  readonly parameters: Set<string>;
  /** Names read in the scope itself, for the class body checks. */
  readonly used: Set<string>;
}

const COMPREHENSIONS = new Set([
  'list_comprehension',
  'set_comprehension',
  'dictionary_comprehension',
  'generator_expression',
]);
/** Containers whose identifiers an assignment binds one by one. */
const TARGET_LISTS = new Set([
  'pattern_list',
  'tuple_pattern',
  'list_pattern',
  'tuple',
  'list',
  'expression_list',
  'parenthesized_expression',
  'as_pattern_target',
  'list_splat_pattern',
  'list_splat',
]);
/** Patterns made of other patterns. */
const PATTERNS = new Set([
  'case_pattern',
  'list_pattern',
  'tuple_pattern',
  'dict_pattern',
  'class_pattern',
  'union_pattern',
]);

export function nameOf(source: string, node: PyNode): string {
  return textOf(source, node).normalize('NFKC');
}

/** Builds the scopes and records every identifier where it stands. */
class Collector {
  readonly all: Scope[] = [];
  readonly collected = new Map<Scope, Collected>();
  readonly problems: { at: number; message: string }[] = [];
  readonly module: Scope;

  private readonly source: string;

  constructor(source: string, root: PyNode) {
    this.source = source;
    this.module = this.open('module', root, undefined);
  }

  open(kind: ScopeKind, node: PyNode, parent: Scope | undefined): Scope {
    const scope: Scope = { kind, node, parent, children: [], variables: new Map() };
    parent?.children.push(scope);
    this.all.push(scope);
    this.collected.set(scope, {
      sites: [],
      bound: new Set(),
      globals: new Set(),
      nonlocals: new Set(),
      parameters: new Set(),
      used: new Set(),
    });
    return scope;
  }

  private of(scope: Scope): Collected {
    return this.collected.get(scope) as Collected;
  }

  problem(node: PyNode, message: string): void {
    this.problems.push({ at: node.start, message });
  }

  use(scope: Scope, node: PyNode): void {
    const name = nameOf(this.source, node);
    this.of(scope).sites.push({ node, name, role: 'use' });
    this.of(scope).used.add(name);
  }

  /** Notes a read by an identifier that is already recorded as a binding. */
  alsoReads(scope: Scope, node: PyNode): void {
    this.of(scope).used.add(nameOf(this.source, node));
  }

  bind(scope: Scope, node: PyNode, kind: BindingKind, extra: Partial<Binding> = {}): void {
    const name = nameOf(this.source, node);
    const own = this.of(scope);
    if (kind === 'parameter') {
      if (own.parameters.has(name)) {
        this.problem(node, `duplicate argument '${name}' in function definition`);
      }
      own.parameters.add(name);
    }
    own.bound.add(name);
    own.sites.push({ node, name, role: 'bind', binding: { node, kind, ...extra } });
  }

  declare(scope: Scope, node: PyNode, role: 'global' | 'nonlocal'): void {
    const name = nameOf(this.source, node);
    const own = this.of(scope);
    const other = role === 'global' ? own.nonlocals : own.globals;
    if (other.has(name)) this.problem(node, `name '${name}' is nonlocal and global`);
    else if (own.parameters.has(name))
      this.problem(node, `name '${name}' is parameter and ${role}`);
    else if (own.sites.some((site) => site.name === name && site.role !== role)) {
      this.problem(node, `name '${name}' is used prior to ${role} declaration`);
    }
    (role === 'global' ? own.globals : own.nonlocals).add(name);
    own.sites.push({ node, name, role });
  }

  /** The function or module a walrus binds in: comprehensions are skipped. */
  walrusScope(scope: Scope, node: PyNode): Scope {
    let target = scope;
    while (target.kind === 'comprehension' && target.parent) target = target.parent;
    if (target.kind === 'class' && target !== scope) {
      this.problem(
        node,
        'assignment expression within a comprehension cannot be used in a class body',
      );
    }
    return target;
  }
}

/** Walks the tree, opening scopes and recording sites. */
function collect(root: PyNode, c: Collector): void {
  const visitAll = (nodes: readonly PyNode[], scope: Scope) => {
    for (const node of nodes) visit(node, scope);
  };

  /** Binds the names an assignment target holds; attributes and subscripts are only read. */
  function targets(node: PyNode, scope: Scope, kind: BindingKind = 'assignment'): void {
    const plain = node.parent?.type === 'assignment' && node.field === 'left';
    if (node.type === 'identifier') c.bind(scope, node, kind, plain ? { plain: true } : {});
    else if (TARGET_LISTS.has(node.type))
      for (const child of namedChildren(node)) targets(child, scope, kind);
    else visit(node, scope);
  }

  function parameters(list: PyNode, outer: Scope, inner: Scope): void {
    const items = namedChildren(list);
    const slash = items.findIndex((item) => item.type === 'positional_separator');
    let keywordOnly = false;
    items.forEach((item, index) => {
      const bind = (name: PyNode | undefined, kind: ParameterKind) => {
        if (name) c.bind(inner, name, 'parameter', { parameter: { kind, first: index === 0 } });
      };
      const plain = (): ParameterKind =>
        index < slash ? 'positional-only' : keywordOnly ? 'keyword-only' : 'positional';
      const star = (node: PyNode) => {
        const name = namedChildren(node)[0];
        if (node.type === 'list_splat_pattern') {
          keywordOnly = true;
          bind(name, 'args');
        } else {
          bind(name, 'kwargs');
        }
      };
      switch (item.type) {
        case 'identifier':
          bind(item, plain());
          break;
        case 'keyword_separator':
          keywordOnly = true;
          break;
        case 'list_splat_pattern':
        case 'dictionary_splat_pattern':
          star(item);
          break;
        case 'typed_parameter': {
          const [name] = namedChildren(item);
          if (name?.type === 'identifier') bind(name, plain());
          else if (name) star(name);
          visitAll(
            item.children.filter((child) => child.field === 'type'),
            outer,
          );
          break;
        }
        case 'default_parameter':
        case 'typed_default_parameter':
          bind(fieldOf(item, 'name'), plain());
          visitAll(
            item.children.filter((child) => child.field !== 'name'),
            outer,
          );
          break;
      }
    });
  }

  function definition(node: PyNode, scope: Scope): void {
    const name = fieldOf(node, 'name');
    const isClass = node.type === 'class_definition';
    if (name) c.bind(scope, name, isClass ? 'class' : 'function', { definition: node });
    const inner = c.open(isClass ? 'class' : 'function', node, scope);
    for (const child of node.children) {
      if (child.field === 'name' || !child.named) continue;
      if (child.field === 'body') visit(child, inner);
      else if (child.field === 'parameters') parameters(child, scope, inner);
      else visit(child, scope);
    }
  }

  function comprehension(node: PyNode, scope: Scope): void {
    const inner = c.open('comprehension', node, scope);
    const first = node.children.find((child) => child.type === 'for_in_clause');
    for (const child of namedChildren(node)) {
      if (child.type !== 'for_in_clause') {
        visit(child, inner);
        continue;
      }
      for (const part of namedChildren(child)) {
        if (part.field === 'left') targets(part, inner);
        else visit(part, child === first && part.field === 'right' ? scope : inner);
      }
    }
  }

  /** Names in imports bind; the module paths are not variables. */
  function imports(node: PyNode, scope: Scope): void {
    for (const name of node.children.filter((child) => child.field === 'name')) {
      const bound =
        name.type === 'aliased_import'
          ? fieldOf(name, 'alias')
          : namedChildren(name).find((part) => part.type === 'identifier');
      if (bound) c.bind(scope, bound, 'import');
    }
    if (
      node.children.some((child) => child.type === 'wildcard_import') &&
      scope.kind !== 'module'
    ) {
      c.problem(node, 'import * only allowed at module level');
    }
  }

  /**
   * Patterns of a match statement: a bare name captures, a dotted one is read, and the class in
   * a class pattern is read. Literals are visited as expressions.
   */
  function pattern(node: PyNode, scope: Scope): void {
    switch (node.type) {
      case 'dotted_name': {
        const [head, ...rest] = namedChildren(node);
        const read = rest.length > 0 || node.parent?.type === 'class_pattern';
        if (head) {
          if (read) c.use(scope, head);
          else c.bind(scope, head, 'assignment');
        }
        return;
      }
      case 'keyword_pattern':
        // The first name is an attribute of the subject.
        for (const child of namedChildren(node).slice(1)) pattern(child, scope);
        return;
      case 'splat_pattern':
      case 'as_pattern':
        for (const child of namedChildren(node)) {
          if (child.type === 'identifier') c.bind(scope, child, 'assignment');
          else pattern(child, scope);
        }
        return;
    }
    if (PATTERNS.has(node.type)) for (const child of namedChildren(node)) pattern(child, scope);
    else visit(node, scope);
  }

  function lambda(node: PyNode, scope: Scope): void {
    const inner = c.open('lambda', node, scope);
    const list = fieldOf(node, 'parameters');
    if (list) parameters(list, scope, inner);
    const body = fieldOf(node, 'body');
    if (body) visit(body, inner);
  }

  /** `x = ...` and `for x in ...`: the left side binds, the rest is read. */
  function assignment(node: PyNode, scope: Scope): void {
    for (const child of namedChildren(node)) {
      if (child.field === 'left') targets(child, scope);
      else visit(child, scope);
    }
  }

  /** `x += ...` binds x and reads it; `a.b += ...` reads a. */
  function augmented(node: PyNode, scope: Scope): void {
    const left = fieldOf(node, 'left');
    if (left?.type === 'identifier') {
      c.bind(scope, left, 'assignment');
      c.alsoReads(scope, left);
    } else if (left) {
      visit(left, scope);
    }
    const right = fieldOf(node, 'right');
    if (right) visit(right, scope);
  }

  /** `with a as x` and `except E as x`: the alias binds. */
  function asPattern(node: PyNode, scope: Scope): void {
    const alias = fieldOf(node, 'alias');
    for (const child of namedChildren(node)) {
      if (child === alias) targets(child, scope);
      else visit(child, scope);
    }
  }

  /** `(x := ...)`, which binds x in the scope a walrus binds in. */
  function namedExpression(node: PyNode, scope: Scope): void {
    const name = fieldOf(node, 'name');
    if (name) c.bind(c.walrusScope(scope, node), name, 'assignment');
    const value = fieldOf(node, 'value');
    if (value) visit(value, scope);
  }

  function visit(node: PyNode, scope: Scope): void {
    switch (node.type) {
      case 'identifier':
        c.use(scope, node);
        return;
      case 'function_definition':
      case 'class_definition':
        definition(node, scope);
        return;
      case 'lambda':
        lambda(node, scope);
        return;
      case 'assignment':
      case 'for_statement':
        assignment(node, scope);
        return;
      case 'augmented_assignment':
        augmented(node, scope);
        return;
      case 'as_pattern':
        asPattern(node, scope);
        return;
      case 'named_expression':
        namedExpression(node, scope);
        return;
      case 'delete_statement':
        for (const child of namedChildren(node)) targets(child, scope, 'delete');
        return;
      case 'import_statement':
      case 'import_from_statement':
      case 'future_import_statement':
        imports(node, scope);
        return;
      case 'global_statement':
      case 'nonlocal_statement': {
        const kind = node.type === 'global_statement' ? 'global' : 'nonlocal';
        for (const name of namedChildren(node)) c.declare(scope, name, kind);
        return;
      }
      case 'attribute':
        for (const child of namedChildren(node))
          if (child.field !== 'attribute') visit(child, scope);
        return;
      case 'keyword_argument': {
        const value = fieldOf(node, 'value');
        if (value) visit(value, scope);
        return;
      }
      case 'case_pattern':
        pattern(node, scope);
        return;
    }
    if (COMPREHENSIONS.has(node.type)) comprehension(node, scope);
    else visitAll(namedChildren(node), scope);
  }

  visit(root, c.module);
}

/** Follows each name to its variable, scope by scope. */
function resolve(c: Collector): Pick<Scopes, 'variableAt' | 'unbound'> {
  const variableAt = new Map<PyNode, Variable>();
  const unbound: PyNode[] = [];
  const own = (scope: Scope) => c.collected.get(scope) as Collected;
  const variable = (scope: Scope, name: string): Variable => {
    let found = scope.variables.get(name);
    if (!found) {
      found = { name, scope, bindings: [], occurrences: [], fixed: undefined };
      scope.variables.set(name, found);
    }
    return found;
  };

  /** A free name seen from `scope`: the functions around it, then the module. */
  const free = (
    scope: Scope | undefined,
    name: string,
    nonlocal: boolean,
  ): Variable | undefined => {
    for (let at = scope; at; at = at.parent) {
      if (at.kind === 'class') continue;
      const { globals, nonlocals, bound } = own(at);
      if (at.kind === 'module' || globals.has(name)) {
        return nonlocal ? undefined : c.module.variables.get(name);
      }
      if (nonlocals.has(name)) continue;
      if (bound.has(name)) return at.variables.get(name);
    }
    return undefined;
  };

  const find = (scope: Scope, site: Site): Variable | undefined => {
    const { globals, nonlocals, bound } = own(scope);
    if (globals.has(site.name)) return variable(c.module, site.name);
    if (nonlocals.has(site.name)) return free(scope.parent, site.name, true);
    if (bound.has(site.name) || scope.kind === 'module') return scope.variables.get(site.name);
    return free(scope.parent, site.name, false);
  };

  // Variables first, so a name can be found from any scope whatever order scopes come in.
  for (const scope of c.all) {
    const { bound, globals, nonlocals } = own(scope);
    for (const name of bound) {
      if (globals.has(name)) variable(c.module, name);
      else if (!nonlocals.has(name)) variable(scope, name);
    }
    for (const name of globals) variable(c.module, name);
  }

  for (const scope of c.all) {
    const { sites, nonlocals } = own(scope);
    for (const site of sites) {
      const found = find(scope, site);
      if (!found) {
        if (site.role === 'nonlocal' || nonlocals.has(site.name)) {
          c.problem(site.node, `no binding for nonlocal '${site.name}' found`);
        } else if (site.role === 'use') {
          unbound.push(site.node);
        }
        continue;
      }
      found.occurrences.push(site.node);
      if (site.binding) found.bindings.push(site.binding);
      variableAt.set(site.node, found);
    }
  }
  return { variableAt, unbound };
}

/**
 * A class body that binds a name and also reads it reads the class's own entry or the module's,
 * never a function's around it, whatever was bound first. Renaming either outer name could
 * change which one such a read finds, so both keep their names.
 */
function freezeClassReads(c: Collector): void {
  for (const scope of c.all) {
    if (scope.kind !== 'class') continue;
    const { bound, used } = c.collected.get(scope) as Collected;
    for (const name of used) {
      if (!bound.has(name)) continue;
      for (let at = scope.parent; at; at = at.parent) {
        const outer = at.variables.get(name);
        if (outer) outer.fixed ??= 'read in a class body that binds it too';
      }
    }
  }
}

/** Definitions that open a scope of their own, which the code at a module's top is not in. */
const DEFINITIONS = new Set(['function_definition', 'lambda', 'class_definition']);

/** Whether a binding is made by the module's own code, not by a function's `global` one. */
function atTop(binding: Binding): boolean {
  for (let at = (binding.definition ?? binding.node).parent; at; at = at.parent) {
    if (DEFINITIONS.has(at.type)) return false;
  }
  return true;
}

/** Whether a binding is `sub` of `from . import sub`, a module of the package it is in. */
function bindsSubmodule(source: string, binding: Binding): boolean {
  if (binding.kind !== 'import') return false;
  let statement: PyNode | undefined = binding.node;
  while (statement && statement.type !== 'import_from_statement') statement = statement.parent;
  const module = statement && fieldOf(statement, 'module_name');
  return module !== undefined && textOf(source, module) === '.';
}

/**
 * The names a module binds by the code at its top, in the blocks of its if, try, with, for, while
 * and match statements too; not the ones its functions bind after `global`, which may never run.
 * With `submodules` false, `from . import sub` does not count: it binds a module of the package.
 */
export function moduleLevelNames(source: string, scopes: Scopes, submodules = true): Set<string> {
  const names = new Set<string>();
  for (const variable of scopes.module.variables.values()) {
    const binds = variable.bindings.some(
      (binding) =>
        binding.kind !== 'delete' &&
        atTop(binding) &&
        (submodules || !bindsSubmodule(source, binding)),
    );
    if (binds) names.add(variable.name);
  }
  return names;
}

export function buildScopes(source: string, root: PyNode): ScopesOutcome {
  const c = new Collector(source, root);
  collect(root, c);
  const resolved = resolve(c);
  freezeClassReads(c);
  const first = c.problems.reduce<{ at: number; message: string } | undefined>(
    (earliest, problem) => (!earliest || problem.at < earliest.at ? problem : earliest),
    undefined,
  );
  if (first)
    return { ok: false, error: { message: first.message, ...positionOf(source, first.at) } };
  return { ok: true, scopes: { module: c.module, all: c.all, ...resolved } };
}
