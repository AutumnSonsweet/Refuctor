/**
 * Code written just in case, and kept because nobody dares delete it: a `global` for module
 * variables a function only reads, a function's own `import json` though the module imports it
 * already, and `try: ... except Exception: pass` around an assignment that cannot fail.
 */
import { indentAt } from '../lines.ts';
import type { Scope, Variable } from '../scopes.ts';
import { STDLIB_MODULES } from '../stdlib.ts';
import { fieldOf, namedChildren, type PyNode, walk } from '../tree.ts';
import { blockOf, firstInBody, standsAlone, unitOf } from './blocks.ts';
import { innermostScope, isBuiltin } from './facts.ts';
import { moduleInHead } from './head.ts';
import type { PyContext, PyTransform } from './types.ts';

/**
 * The functions that read a module variable in their own body, by the function's scope. Functions
 * that bind the name themselves or declare it global or nonlocal already are left out: a `global`
 * or an `import` there would clash with what they say.
 */
function readers(ctx: PyContext, variable: Variable): Scope[] {
  const bound = new Set(variable.bindings.map((binding) => binding.node));
  const declared = new Set<PyNode>();
  const read = new Set<PyNode>();
  for (const node of variable.occurrences) {
    const at = innermostScope(ctx, node);
    const type = node.parent?.type;
    if (!at) continue;
    if (type === 'global_statement' || type === 'nonlocal_statement') declared.add(at);
    else if (!bound.has(node)) read.add(at);
  }
  return ctx.analysis.all.filter(
    (scope) =>
      scope.kind === 'function' &&
      read.has(scope.node) &&
      !declared.has(scope.node) &&
      !scope.variables.has(variable.name),
  );
}

/**
 * `global TAX` first thing in a function that only reads the module's TAX. A free name in a
 * function is looked up in the module anyway, and the function binds no TAX of its own, so the
 * declaration changes nothing. Only for module variables that assignments bind: `global json`
 * would give the game away.
 */
function needlessGlobals(ctx: PyContext): number {
  const declared = new Map<Scope, string[]>();
  for (const variable of ctx.analysis.module.variables.values()) {
    const { name, bindings } = variable;
    if (name.startsWith('__') || !bindings.length) continue;
    if (!bindings.every((binding) => binding.kind === 'assignment')) continue;
    for (const scope of readers(ctx, variable)) {
      const names = declared.get(scope);
      if (names) names.push(name);
      else declared.set(scope, [name]);
    }
  }
  let changes = 0;
  for (const [scope, names] of declared) {
    if (!ctx.rng.chance(ctx.tuning.justInCase.global)) continue;
    const some = ctx.rng.shuffle(names).slice(0, 1 + ctx.rng.int(names.length));
    firstInBody(ctx.source, ctx.edits, scope.node, `global ${some.join(', ')}`);
    changes++;
  }
  return changes;
}

/**
 * `import json` again first thing in a function that reads the module's json, or `import json as
 * _json` for the module's _json. The head imported it before any function could run and nothing
 * binds the name again, so the import finds the same module, already loaded, and does nothing
 * else. Only for the standard library, whose modules have no business being replaced, for names
 * no string mentions, as `mock.patch` would put something else in the module's place, and for
 * names nothing else in the file binds.
 */
function localImports(ctx: PyContext): number {
  let changes = 0;
  for (const variable of ctx.analysis.module.variables.values()) {
    const { name } = variable;
    const module = moduleInHead(ctx, name);
    if (!module || !STDLIB_MODULES.has(module) || variable.fixed) continue;
    // Not even a function's local of that name, though that would be another variable.
    if (ctx.analysis.all.some((scope) => scope.kind !== 'module' && scope.variables.has(name)))
      continue;
    const statement = module === name ? `import ${name}` : `import ${module} as ${name}`;
    for (const scope of readers(ctx, variable)) {
      if (!ctx.rng.chance(ctx.tuning.justInCase.localImport)) continue;
      firstInBody(ctx.source, ctx.edits, scope.node, statement);
      changes++;
    }
  }
  return changes;
}

/** Literals whose value Python makes without running any code that could fail. */
function cannotFail(node: PyNode): boolean {
  switch (node.type) {
    case 'integer':
    case 'float':
    case 'true':
    case 'false':
    case 'none':
      return true;
    case 'string':
    case 'concatenated_string': {
      let interpolated = false;
      walk(node, (inner) => {
        interpolated ||= inner.type === 'interpolation';
      });
      return !interpolated;
    }
    case 'unary_operator': {
      const operand = fieldOf(node, 'argument');
      return operand?.type === 'integer' || operand?.type === 'float';
    }
    case 'list':
    case 'dictionary':
    case 'tuple':
      return namedChildren(node).length === 0;
    default:
      return false;
  }
}

/**
 * `try: x = 0` with `except Exception: pass` after it. Giving a literal to a local cannot fail,
 * so the handler never runs, and KeyboardInterrupt is no Exception it could swallow.
 */
function needlessTries(ctx: PyContext): number {
  const { source, edits, rng } = ctx;
  if (!isBuiltin(ctx, 'Exception')) return 0;
  const statements: PyNode[] = [];
  walk(ctx.root, (node) => {
    const [assignment, ...rest] = node.type === 'expression_statement' ? namedChildren(node) : [];
    if (assignment?.type !== 'assignment' || rest.length) return;
    const left = fieldOf(assignment, 'left');
    const right = fieldOf(assignment, 'right');
    if (left?.type !== 'identifier' || !right || !cannotFail(right)) return;
    if (ctx.analysis.variableAt.get(left)?.scope.kind !== 'function') return;
    if (standsAlone(source, edits, node)) statements.push(node);
  });
  let changes = 0;
  for (const statement of statements) {
    if (!rng.chance(ctx.tuning.justInCase.needlessTry)) continue;
    const unit = unitOf(source, blockOf(statement) as PyNode);
    const indent = indentAt(source, statement.start);
    const lines = [
      'try:',
      `${unit}${source.slice(statement.start, statement.end)}`,
      'except Exception:',
      `${unit}pass  # ${rng.pick(ctx.pyPools.justInCase)}`,
    ];
    edits.replace(statement.start, statement.end, lines.join(`\n${indent}`));
    changes++;
  }
  return changes;
}

export const justInCase: PyTransform = {
  id: 'just-in-case',
  run(ctx) {
    return needlessGlobals(ctx) + localImports(ctx) + needlessTries(ctx);
  },
};
