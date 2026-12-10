/**
 * Go scopes as the Go specification draws them: which names each block declares, and which
 * declaration every name in the file stands for.
 *
 * - The package block holds the file's top-level constants, variables, types and functions, and
 *   the file block its imports. Their order does not matter. Methods, `init` and `_` are declared
 *   in neither.
 * - A function's receiver, type parameters, parameters and results share one block with the top
 *   level of its body, so `x, err := f()` there reuses a parameter `err`. Function literals have
 *   blocks of their own.
 * - `if`, `for`, `switch` and `select` statements are blocks, and so is each case of a switch or
 *   select; an `else if` stands inside the `if` before it, so the names its initializer declares
 *   are seen all down the chain.
 * - A local constant or variable is seen from the end of its spec or statement, so the `x` of
 *   `x := x + 1` on the right is an outer one; a local type from its name on, so it can refer to
 *   itself. Parameters are seen in the body only, type parameters from their list on.
 * - `:=` declares the names its block does not have yet and assigns the others.
 * - A type switch's `v := x.(type)` is one name for every case.
 * - Labels have a namespace of their own, one per function body.
 *
 * Names nothing in the file declares are predeclared, or declared by another file of the package
 * or by an import, and stand for nothing here. Field and method names are never looked up, and
 * nor is the key of a composite literal of a struct type, which names a field: where the
 * literal's type cannot be told (a type parameter, a type of another file), the name its key
 * would stand for keeps its name. So does a name in a constant's expression that the constants
 * after it repeat, since each repetition reads it afresh.
 */
import { fieldOf, fieldsOf, type GoNode, NAME_TYPES, nameOf } from './tree.ts';

type ScopeKind =
  | 'package'
  | 'file'
  | 'function'
  | 'type'
  | 'block'
  | 'if'
  | 'for'
  | 'switch'
  | 'case';

export type VariableKind =
  | 'var'
  | 'const'
  | 'type'
  | 'func'
  | 'parameter'
  | 'result'
  | 'receiver'
  | 'type-parameter'
  | 'import'
  | 'label';

export interface Variable {
  readonly name: string;
  readonly kind: VariableKind;
  readonly scope: Scope;
  /** The name that declares it. */
  readonly declaration: GoNode;
  /** Where it starts to be seen: a name before this offset finds an outer declaration. */
  readonly from: number;
  /** The spec or declaration it comes from: a type's spec, a function's declaration. */
  readonly spec: GoNode | undefined;
  /** Every name that stands for it, its declaration included, in source order. */
  readonly occurrences: GoNode[];
  /** Why it must keep its name, if it must. */
  frozen: string | undefined;
}

export interface Scope {
  readonly kind: ScopeKind;
  /** The node the block covers: the file, a function, a statement, a case. */
  readonly node: GoNode;
  readonly parent: Scope | undefined;
  readonly children: Scope[];
  /** The names declared here. */
  readonly variables: Map<string, Variable>;
  /** In a function, the labels of its body. */
  readonly labels: Map<string, Variable>;
}

export interface Scopes {
  readonly package: Scope;
  readonly file: Scope;
  /** Every scope, each before the scopes inside it. */
  readonly all: readonly Scope[];
  /** The declaration each name stands for, for names that stand for one in this file. */
  readonly variableAt: ReadonlyMap<GoNode, Variable>;
  /** Names that stand for something declared outside the file, or predeclared. */
  readonly outside: readonly GoNode[];
  /** Keys of composite literals that name a field of a struct. */
  readonly fieldKeys: ReadonlySet<GoNode>;
  /** Keys that may name a field or stand for a declaration, which keeps its name. */
  readonly unsureKeys: ReadonlySet<GoNode>;
}

/** A name to look up once every declaration is known. */
interface Reference {
  readonly node: GoNode;
  readonly scope: Scope;
}

/** How a composite literal reads its keys. */
type LiteralKind = 'struct' | 'expression' | 'foreign' | 'unknown';

/** Statements that open a block of their own. */
const BLOCK_STATEMENTS: Readonly<Record<string, ScopeKind>> = {
  if_statement: 'if',
  for_statement: 'for',
  expression_switch_statement: 'switch',
  select_statement: 'switch',
  expression_case: 'case',
  type_case: 'case',
  default_case: 'case',
  communication_case: 'case',
  block: 'block',
};

/** What a key that may name a field is: a field may be called `nil` or `iota` too. */
const KEY_NAMES = new Set(['identifier', 'true', 'false', 'nil', 'iota']);

/** Types whose parameter names declare nothing: they only document the signature. */
const SIGNATURE_TYPES = new Set(['function_type', 'method_spec', 'method_elem']);

/** The names in a list, without its commas. */
function namesIn(list: GoNode | undefined): GoNode[] {
  return list ? list.children.filter((child) => NAME_TYPES.has(child.type)) : [];
}

class Builder {
  readonly #source: string;
  readonly all: Scope[] = [];
  readonly #references: Reference[] = [];
  readonly #labels: Reference[] = [];
  /** Keys of composite literals, and the scope they stand in. */
  readonly #keys: Reference[] = [];
  /** The scope each spec of a type reads its type in. */
  readonly #typeScopes = new Map<GoNode, Scope>();
  /** The scope each composite literal stands in. */
  readonly #literalScopes = new Map<GoNode, Scope>();
  /** Constant groups, for their repeated expressions. */
  readonly #constGroups: GoNode[] = [];
  readonly variableAt = new Map<GoNode, Variable>();
  readonly outside: GoNode[] = [];
  readonly fieldKeys = new Set<GoNode>();
  readonly unsureKeys = new Set<GoNode>();

  constructor(source: string) {
    this.#source = source;
  }

  scope(kind: ScopeKind, node: GoNode, parent: Scope | undefined): Scope {
    const scope: Scope = {
      kind,
      node,
      parent,
      children: [],
      variables: new Map(),
      labels: new Map(),
    };
    parent?.children.push(scope);
    this.all.push(scope);
    return scope;
  }

  /** Declares the name at a node in a scope; a second declaration of a name freezes both. */
  declare(
    scope: Scope,
    node: GoNode,
    kind: VariableKind,
    from: number,
    spec?: GoNode,
  ): Variable | undefined {
    const name = nameOf(this.#source, node);
    if (name === '_') return undefined;
    const table = kind === 'label' ? scope.labels : scope.variables;
    const existing = table.get(name);
    if (existing) {
      existing.frozen = 'declared twice';
      this.#occurs(existing, node);
      return existing;
    }
    const variable: Variable = {
      name,
      kind,
      scope,
      declaration: node,
      from,
      spec,
      occurrences: [],
      frozen: undefined,
    };
    table.set(name, variable);
    this.#occurs(variable, node);
    return variable;
  }

  /** A name on the left of `:=`: a new variable, unless its block already has one. */
  define(scope: Scope, node: GoNode, from: number): void {
    const name = nameOf(this.#source, node);
    if (name === '_') return;
    const existing = scope.variables.get(name);
    if (existing) this.#occurs(existing, node);
    else this.declare(scope, node, 'var', from);
  }

  /** Declares a top-level name in the package block, or a local one in its block. */
  declareIn(scope: Scope, node: GoNode, kind: VariableKind, from: number, spec?: GoNode): void {
    if (scope.kind === 'file') this.declare(scope.parent as Scope, node, kind, 0, spec);
    else this.declare(scope, node, kind, from, spec);
  }

  #occurs(variable: Variable, node: GoNode): void {
    variable.occurrences.push(node);
    this.variableAt.set(node, variable);
  }

  // Walking the tree: declarations now, names to look up later.

  visit(node: GoNode, scope: Scope): void {
    const own = BLOCK_STATEMENTS[node.type];
    if (NAME_TYPES.has(node.type)) this.#name(node, scope);
    else if (own) this.#block(node, this.scope(own, node, scope));
    else if (!this.#special(node, scope)) this.#children(node, scope);
  }

  /** Visits a node that declares names, or leaves some out, in a way of its own; false if not. */
  #special(node: GoNode, scope: Scope): boolean {
    switch (node.type) {
      case 'comment':
      case 'package_clause':
        break;
      case 'import_spec':
        this.#importSpec(node, scope);
        break;
      case 'function_declaration':
      case 'method_declaration':
      case 'func_literal':
        this.#function(node, scope);
        break;
      case 'type_spec':
      case 'type_alias':
        this.#typeSpec(node, scope);
        break;
      case 'var_spec':
      case 'const_spec':
        this.#valueSpec(node, scope);
        break;
      case 'short_var_declaration':
        this.#shortVar(node, scope);
        break;
      case 'type_switch_statement':
        this.#typeSwitch(node, scope);
        break;
      case 'labeled_statement':
        this.#labeled(node, scope);
        break;
      case 'qualified_type':
        // pkg.Name: the name belongs to the package.
        this.#visitIf(fieldOf(node, 'package'), scope);
        break;
      case 'keyed_element':
        this.#keyed(node, scope);
        break;
      case 'const_declaration':
        this.#constGroups.push(node);
        return false;
      case 'composite_literal':
        this.#literalScopes.set(node, scope);
        return false;
      default:
        if (!SIGNATURE_TYPES.has(node.type)) return false;
        this.#signature(node, scope);
    }
    return true;
  }

  #children(node: GoNode, scope: Scope): void {
    for (const child of node.children) this.visit(child, scope);
  }

  #visitIf(node: GoNode | undefined, scope: Scope): void {
    if (node) this.visit(node, scope);
  }

  #name(node: GoNode, scope: Scope): void {
    if (node.type === 'field_identifier') return;
    if (node.type === 'label_name') {
      this.#labels.push({ node, scope });
      return;
    }
    if (nameOf(this.#source, node) !== '_') this.#references.push({ node, scope });
  }

  /**
   * A statement with a block of its own: its children are visited in it, and those that are
   * blocks or cases open blocks inside it. A `for` declares the variables of its range clause
   * for the body only, after the expression it ranges over.
   */
  #block(node: GoNode, scope: Scope): void {
    for (const child of node.children) {
      if (child.type === 'range_clause' && child.children.some((c) => c.type === ':=')) {
        this.#visitIf(fieldOf(child, 'right'), scope);
        const body = fieldOf(node, 'body');
        for (const name of namesIn(fieldOf(child, 'left'))) {
          this.define(scope, name, body?.start ?? node.end);
        }
      } else if (
        child.type === 'receive_statement' &&
        child.children.some((c) => c.type === ':=')
      ) {
        this.#visitIf(fieldOf(child, 'right'), scope);
        for (const name of namesIn(fieldOf(child, 'left'))) this.define(scope, name, child.end);
      } else {
        this.visit(child, scope);
      }
    }
  }

  #importSpec(node: GoNode, scope: Scope): void {
    const name = fieldOf(node, 'name');
    if (name?.type === 'package_identifier') this.declare(scope, name, 'import', 0);
  }

  /** A function, method or function literal, which is a block of its own. */
  #function(node: GoNode, outer: Scope): void {
    const name = fieldOf(node, 'name');
    if (node.type === 'function_declaration' && name && nameOf(this.#source, name) !== 'init') {
      this.declareIn(outer, name, 'func', 0, node);
    }
    const scope = this.scope('function', node, outer);
    const body = fieldOf(node, 'body');
    // Parameters, results and the receiver are seen in the body alone.
    const from = body?.start ?? node.end;
    const receiver = fieldOf(node, 'receiver');
    if (receiver) this.#receiver(receiver, scope, from);
    this.#typeParameters(fieldOf(node, 'type_parameters'), scope);
    this.#parameters(fieldOf(node, 'parameters'), scope, 'parameter', from);
    const result = fieldOf(node, 'result');
    if (result?.type === 'parameter_list') this.#parameters(result, scope, 'result', from);
    else if (result) this.visit(result, scope);
    // The top level of the body is the function's own block.
    if (body) this.#block(body, scope);
  }

  /** `(l *List[T])`: the receiver, and the type parameters it declares. */
  #receiver(list: GoNode, scope: Scope, from: number): void {
    for (const declaration of list.children) {
      if (!declaration.named || declaration.type === 'comment') continue;
      for (const name of fieldsOf(declaration, 'name')) {
        this.declare(scope, name, 'receiver', from);
      }
      let type = fieldOf(declaration, 'type');
      while (type?.type === 'pointer_type' || type?.type === 'parenthesized_type') {
        type = type.children.find((child) => child.named);
      }
      if (type?.type !== 'generic_type') {
        this.#visitIf(type, scope);
        continue;
      }
      this.#visitIf(fieldOf(type, 'type'), scope);
      for (const argument of fieldOf(type, 'type_arguments')?.children ?? []) {
        if (NAME_TYPES.has(argument.type)) {
          this.declare(scope, argument, 'type-parameter', argument.start);
        }
      }
    }
  }

  #typeParameters(list: GoNode | undefined, scope: Scope): void {
    if (!list) return;
    for (const declaration of list.children) {
      for (const name of fieldsOf(declaration, 'name')) {
        this.declare(scope, name, 'type-parameter', list.start);
      }
    }
    for (const declaration of list.children) this.#visitIf(fieldOf(declaration, 'type'), scope);
  }

  #parameters(list: GoNode | undefined, scope: Scope, kind: VariableKind, from: number): void {
    for (const { names, type } of parametersOf(list)) {
      for (const name of names) this.declare(scope, name, kind, from);
      this.#visitIf(type, scope);
    }
  }

  /** A function type or interface method: its parameter names declare nothing. */
  #signature(node: GoNode, scope: Scope): void {
    for (const child of node.children) {
      if (child.type === 'parameter_list') {
        for (const { type } of parametersOf(child)) this.#visitIf(type, scope);
      } else if (child.field !== 'name') {
        this.visit(child, scope);
      }
    }
  }

  #typeSpec(node: GoNode, scope: Scope): void {
    const name = fieldOf(node, 'name');
    if (name) this.declareIn(scope, name, 'type', name.start, node);
    const parameters = fieldOf(node, 'type_parameters');
    const inner = parameters ? this.scope('type', node, scope) : scope;
    this.#typeParameters(parameters, inner);
    this.#typeScopes.set(node, inner);
    this.#visitIf(fieldOf(node, 'type'), inner);
  }

  #valueSpec(node: GoNode, scope: Scope): void {
    const kind = node.type === 'const_spec' ? 'const' : 'var';
    for (const child of node.children) {
      if (child.field !== 'name') this.visit(child, scope);
    }
    for (const name of fieldsOf(node, 'name')) this.declareIn(scope, name, kind, node.end, node);
  }

  #shortVar(node: GoNode, scope: Scope): void {
    this.#visitIf(fieldOf(node, 'right'), scope);
    for (const name of namesIn(fieldOf(node, 'left'))) this.define(scope, name, node.end);
  }

  /**
   * `switch v := x.(type)`: `v` is declared in every case, so it may share its name with what the
   * initializer declares. It gets a block of its own, around the cases.
   */
  #typeSwitch(node: GoNode, outer: Scope): void {
    const scope = this.scope('switch', node, outer);
    const alias = namesIn(fieldOf(node, 'alias'));
    const clauses = node.children.filter(
      (c) => c.type === 'type_case' || c.type === 'default_case',
    );
    for (const child of node.children) {
      if (child.field !== 'alias' && !clauses.includes(child)) this.visit(child, scope);
    }
    const cases = alias.length > 0 ? this.scope('switch', node, scope) : scope;
    const from = clauses[0]?.start ?? node.end;
    for (const name of alias) this.declare(cases, name, 'var', from);
    for (const clause of clauses) this.visit(clause, cases);
  }

  #labeled(node: GoNode, scope: Scope): void {
    const label = fieldOf(node, 'label');
    if (label) this.declare(functionOf(scope), label, 'label', 0);
    for (const child of node.children) if (child !== label) this.visit(child, scope);
  }

  /** `key: value`: a key that is a bare name waits until the literal's type is known. */
  #keyed(node: GoNode, scope: Scope): void {
    const [key, ...rest] = node.children.filter((child) => child.named);
    const named = key?.children.filter((child) => child.named) ?? [];
    const [only] = named;
    if (key?.type === 'literal_element' && named.length === 1 && only && KEY_NAMES.has(only.type)) {
      this.#keys.push({ node: only, scope });
    } else if (key) {
      this.visit(key, scope);
    }
    for (const child of rest) this.visit(child, scope);
  }

  // Looking names up, once every declaration is known.

  resolve(): void {
    for (const { node, scope } of this.#references) this.#resolve(node, scope);
    for (const { node, scope } of this.#labels) {
      const label = functionOf(scope).labels.get(nameOf(this.#source, node));
      if (label) this.#occurs(label, node);
    }
    for (const { node, scope } of this.#keys) {
      const kind = this.#literalKind(literalOf(node), 0);
      const name = nameOf(this.#source, node);
      if (kind === 'struct') {
        this.fieldKeys.add(node);
        continue;
      }
      // Another package's struct can only be given its exported fields.
      const sure = kind === 'expression' || (kind === 'foreign' && !/^\p{Lu}/u.test(name));
      const variable = this.#resolve(node, scope);
      if (sure) continue;
      this.unsureKeys.add(node);
      if (variable) variable.frozen ??= 'may be a field name';
    }
    this.#freezeRepeated();
    for (const scope of this.all) {
      for (const variable of [...scope.variables.values(), ...scope.labels.values()]) {
        variable.occurrences.sort((a, b) => a.start - b.start);
      }
    }
  }

  #lookup(scope: Scope, name: string, at: number): Variable | undefined {
    for (let current: Scope | undefined = scope; current; current = current.parent) {
      const variable = current.variables.get(name);
      if (variable && variable.from <= at) return variable;
    }
    return undefined;
  }

  #resolve(node: GoNode, scope: Scope): Variable | undefined {
    const variable = this.#lookup(scope, nameOf(this.#source, node), node.start);
    if (variable) this.#occurs(variable, node);
    else this.outside.push(node);
    return variable;
  }

  /** How the composite literal a literal value belongs to reads its keys. */
  #literalKind(value: GoNode | undefined, depth: number): LiteralKind {
    const typed = value && this.#typeOf(value, depth);
    if (!typed) return 'unknown';
    return this.#kindOf(typed.type, typed.scope, depth);
  }

  /**
   * The type of a literal value: its composite literal's, or for a value whose type is left out,
   * as in `[]Point{{1, 2}}`, the element or key type of the literal around it.
   */
  #typeOf(value: GoNode, depth: number): { type: GoNode; scope: Scope } | undefined {
    const parent = value.parent;
    if (parent?.type === 'composite_literal') {
      const type = fieldOf(parent, 'type');
      const scope = this.#literalScopes.get(parent);
      return type && scope ? { type, scope } : undefined;
    }
    if (parent?.type !== 'literal_element' || depth > 20) return undefined;
    const holder = parent.parent;
    const isKey =
      holder?.type === 'keyed_element' && holder.children.find((c) => c.named) === parent;
    const outer = holder?.type === 'keyed_element' ? holder.parent : holder;
    const outerType = outer?.type === 'literal_value' ? this.#typeOf(outer, depth + 1) : undefined;
    const container = outerType && this.#underlying(outerType.type, outerType.scope, depth + 1);
    if (!container) return undefined;
    const field = container.type.type === 'map_type' ? (isKey ? 'key' : 'value') : 'element';
    let element = fieldOf(container.type, field);
    // []*Point{{1, 2}} leaves out &Point.
    if (element?.type === 'pointer_type') element = element.children.find((c) => c.named);
    return element ? { type: element, scope: container.scope } : undefined;
  }

  /** A type as written out, through the names declared for it in this file. */
  #underlying(
    type: GoNode,
    scope: Scope,
    depth: number,
  ): { type: GoNode; scope: Scope } | undefined {
    if (depth > 20) return undefined;
    switch (type.type) {
      case 'parenthesized_type': {
        const inner = type.children.find((c) => c.named);
        return inner && this.#underlying(inner, scope, depth + 1);
      }
      case 'generic_type': {
        const base = fieldOf(type, 'type');
        return base && this.#underlying(base, scope, depth + 1);
      }
      case 'type_identifier':
      case 'identifier': {
        const declared = this.#lookup(scope, nameOf(this.#source, type), type.start);
        const spec = declared?.kind === 'type' ? declared.spec : undefined;
        const inner = spec && fieldOf(spec, 'type');
        const innerScope = spec && this.#typeScopes.get(spec);
        return inner && innerScope ? this.#underlying(inner, innerScope, depth + 1) : undefined;
      }
      default:
        return { type, scope };
    }
  }

  #kindOf(type: GoNode, scope: Scope, depth: number): LiteralKind {
    if (type.type === 'qualified_type') return 'foreign';
    if (type.type === 'generic_type') {
      const base = fieldOf(type, 'type');
      if (base?.type === 'qualified_type') return 'foreign';
    }
    const underlying = this.#underlying(type, scope, depth + 1);
    switch (underlying?.type.type) {
      case 'struct_type':
        return 'struct';
      case 'map_type':
      case 'slice_type':
      case 'array_type':
      case 'implicit_length_array_type':
        return 'expression';
      case 'qualified_type':
        return 'foreign';
      default:
        return 'unknown';
    }
  }

  /**
   * In `const ( a = k * 2; k; z )` the constants without a value repeat the expression before
   * them, and each repetition looks its names up where it stands: `z` is the second `k` times
   * two. A rename of either `k` would change what `z` is, so neither keeps a new name.
   */
  #freezeRepeated(): void {
    for (const group of this.#constGroups) {
      const specs = group.children.filter((child) => child.type === 'const_spec');
      const declared = specs.flatMap((spec) => fieldsOf(spec, 'name'));
      const groupNames = new Map<string, GoNode[]>();
      for (const node of declared) {
        const name = nameOf(this.#source, node);
        const nodes = groupNames.get(name);
        if (nodes) nodes.push(node);
        else groupNames.set(name, [node]);
      }
      specs.forEach((spec, index) => {
        const values = fieldOf(spec, 'value');
        const next = specs[index + 1];
        if (!values || !next || fieldOf(next, 'value')) return;
        walkNames(values, (node) => {
          const variable = this.variableAt.get(node);
          if (variable) variable.frozen ??= 'repeated in a constant group';
          for (const same of groupNames.get(nameOf(this.#source, node)) ?? []) {
            const declaredThere = this.variableAt.get(same);
            if (declaredThere) declaredThere.frozen ??= 'repeated in a constant group';
          }
        });
      });
    }
  }
}

/**
 * The parameters of a list, each with its names and type. tree-sitter reads the `a` of
 * `(a, b int)` as a parameter of its own with a type and no name; but a list names all its
 * parameters or none, so in a list where some have names, a parameter with none is a name.
 */
function parametersOf(list: GoNode | undefined): { names: GoNode[]; type: GoNode | undefined }[] {
  const declarations = (list?.children ?? []).filter(
    (child) =>
      child.type === 'parameter_declaration' || child.type === 'variadic_parameter_declaration',
  );
  const named = declarations.some((declaration) => fieldOf(declaration, 'name'));
  return declarations.map((declaration) => {
    const names = fieldsOf(declaration, 'name');
    const type = fieldOf(declaration, 'type');
    const isName = type?.type === 'type_identifier' || type?.type === 'identifier';
    if (named && names.length === 0 && type && isName) return { names: [type], type: undefined };
    return { names, type };
  });
}

/** The function whose body a scope is in, or the file scope at the top. */
function functionOf(scope: Scope): Scope {
  let current = scope;
  while (current.kind !== 'function' && current.parent) current = current.parent;
  return current;
}

/** The literal value a key belongs to. */
function literalOf(key: GoNode): GoNode | undefined {
  // identifier < literal_element < keyed_element < literal_value
  return key.parent?.parent?.parent;
}

function walkNames(node: GoNode, visit: (node: GoNode) => void): void {
  if (NAME_TYPES.has(node.type)) visit(node);
  for (const child of node.children) walkNames(child, visit);
}

/** The scopes of a file that has passed `parseGo`, and what every name in it stands for. */
export function buildScopes(source: string, root: GoNode): Scopes {
  const builder = new Builder(source);
  const pkg = builder.scope('package', root, undefined);
  const file = builder.scope('file', root, pkg);
  for (const child of root.children) builder.visit(child, file);
  builder.resolve();
  return {
    package: pkg,
    file,
    all: builder.all,
    variableAt: builder.variableAt,
    outside: builder.outside,
    fieldKeys: builder.fieldKeys,
    unsureKeys: builder.unsureKeys,
  };
}

/** Statements whose left side a value is written to. */
const WRITTEN_LEFT = new Set([
  'assignment_statement',
  'short_var_declaration',
  'receive_statement',
  'range_clause',
]);

/** Expressions whose operand may have its address taken unseen, and so be changed. */
const ADDRESSED = new Set(['selector_expression', 'index_expression', 'slice_expression']);

/**
 * Whether an occurrence of a name may change what it stands for: written to on the left of `=`,
 * `op=`, a `:=` that does not declare it, a receive in a select case or a range clause; stepped
 * by `++` or `--`; or with its address taken, as `&x` does, and as `x.f`, `x[i]` and `x[a:b]`
 * may unseen (a method with a pointer receiver, an element of an array, a slice of one).
 */
function mayChange(occurrence: GoNode): boolean {
  let at = occurrence;
  while (at.parent?.type === 'parenthesized_expression') at = at.parent;
  const parent = at.parent;
  if (!parent) return false;
  if (parent.type === 'inc_statement' || parent.type === 'dec_statement') return true;
  if (parent.type === 'unary_expression') return fieldOf(parent, 'operator')?.type === '&';
  if (ADDRESSED.has(parent.type)) return fieldOf(parent, 'operand') === at;
  const left = parent.type === 'expression_list' ? parent : at;
  const statement = left.parent;
  return (
    statement !== undefined &&
    WRITTEN_LEFT.has(statement.type) &&
    fieldOf(statement, 'left') === left
  );
}

/**
 * Whether anything may change a variable after its declaration, told from every place it
 * occurs (`mayChange`), so no way of writing it is missed.
 */
export function isChanged(variable: Variable): boolean {
  return variable.occurrences.some((node) => node !== variable.declaration && mayChange(node));
}
