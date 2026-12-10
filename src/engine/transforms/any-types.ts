import type { NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { holdsDirective, namesUnderDirectives } from '../directives.ts';
import { isOverloaded, isThisParameter, OUTSIDE_DECORATORS } from '../typescript.ts';
import { TypeReads } from './shared/type-reads.ts';
import { typeSlots } from './shared/type-slots.ts';
import type { Transform } from './types.ts';

/** Global objects whose methods take anything: `Math.max(any)` is a number all the same. */
const GLOBAL_OBJECTS = new Set([
  'console',
  'Math',
  'JSON',
  'Object',
  'Array',
  'Number',
  'String',
  'Date',
  'Promise',
  'Reflect',
  'Intl',
]);
/** Global functions that take anything. */
const GLOBAL_FUNCTIONS = new Set([
  'String',
  'Number',
  'Boolean',
  'parseInt',
  'parseFloat',
  'isNaN',
  'isFinite',
  'encodeURIComponent',
  'decodeURIComponent',
]);
/** Global classes whose constructors take anything. */
const GLOBAL_CLASSES = new Set(['Date', 'Map', 'Set', 'Error', 'TypeError', 'RangeError', 'URL']);
/** Methods of arrays, strings, numbers, maps, sets and promises: none wants `never`. */
// biome-ignore format: word list
const BUILT_IN_METHODS = new Set([
  'push', 'pop', 'shift', 'unshift', 'slice', 'splice', 'concat', 'join', 'includes', 'indexOf',
  'lastIndexOf', 'map', 'filter', 'reduce', 'forEach', 'some', 'every', 'find', 'findIndex',
  'flat', 'flatMap', 'fill', 'sort', 'reverse', 'at', 'keys', 'values', 'entries', 'get', 'set',
  'has', 'add', 'delete', 'clear', 'toFixed', 'toString', 'toUpperCase', 'toLowerCase', 'trim',
  'split', 'replace', 'replaceAll', 'startsWith', 'endsWith', 'padStart', 'padEnd', 'charAt',
  'substring', 'repeat', 'match', 'test', 'then', 'catch', 'finally', 'localeCompare',
]);

type Fn = t.Function & { returnType?: t.Node | null; typeParameters?: t.Node | null };

/** What a parameter's type sits on: its name, its rest element or its destructuring pattern. */
type Target = t.Identifier | t.RestElement | t.ObjectPattern | t.ArrayPattern;

/** A function whose parameters may all take `any`. */
interface Plan {
  path: NodePath<t.Function>;
  targets: Target[];
}

/** The names the parameters bind, whose values would turn `any`. */
const boundBy = (targets: readonly Target[]) =>
  new Set(targets.flatMap((target) => Object.values(t.getBindingIdentifiers(target))));

const isTarget = (node: t.Node): node is Target =>
  t.isIdentifier(node) ||
  t.isRestElement(node) ||
  t.isObjectPattern(node) ||
  t.isArrayPattern(node);

/** Where a parameter's type sits, if it has one to widen. */
function annotated(param: t.Node): Target | undefined {
  const target = t.isAssignmentPattern(param) ? param.left : param;
  if (!isTarget(target) || isThisParameter(target) || target.decorators?.length) return undefined;
  const annotation = target.typeAnnotation;
  if (!t.isTSTypeAnnotation(annotation) || t.isTSAnyKeyword(annotation.typeAnnotation))
    return undefined;
  return target;
}

/** A key as written, when it is not computed. */
function keyName(key: t.Node, computed: boolean): string[] {
  if (computed) return [];
  return t.isIdentifier(key) ? [key.name] : t.isStringLiteral(key) ? [key.value] : [];
}

/** The names `typeof` and indexed types may know the function by: its own, and what holds it. */
function namesOf(path: NodePath<t.Function>): string[] {
  const { node, parent } = path;
  const names: string[] = [];
  if ((t.isFunctionDeclaration(node) || t.isFunctionExpression(node)) && node.id)
    names.push(node.id.name);
  if (t.isClassMethod(node) || t.isObjectMethod(node))
    names.push(...keyName(node.key, node.computed));
  if (t.isVariableDeclarator(parent) && t.isIdentifier(parent.id)) names.push(parent.id.name);
  if (t.isObjectProperty(parent) || t.isClassProperty(parent))
    names.push(...keyName(parent.key, parent.computed));
  return names;
}

/**
 * Whether a call may be handed `any` where it used to get a typed value: a method of a built-in
 * type, a global function, class or object, or a method of a value that is `any` itself.
 */
function takesAnything(
  path: NodePath<t.CallExpression | t.OptionalCallExpression | t.NewExpression>,
  widened: ReadonlySet<t.Identifier>,
): boolean {
  const { callee } = path.node;
  const global = (name: string) => !path.scope.getBinding(name);
  if (t.isIdentifier(callee))
    return (
      global(callee.name) &&
      (t.isNewExpression(path.node) ? GLOBAL_CLASSES : GLOBAL_FUNCTIONS).has(callee.name)
    );
  if (!t.isMemberExpression(callee) && !t.isOptionalMemberExpression(callee)) return false;
  if (
    !callee.computed &&
    t.isIdentifier(callee.property) &&
    BUILT_IN_METHODS.has(callee.property.name)
  )
    return true;
  let root: t.Node = callee;
  while (t.isMemberExpression(root) || t.isOptionalMemberExpression(root)) root = root.object;
  if (!t.isIdentifier(root)) return false;
  const binding = path.scope.getBinding(root.name);
  return binding ? widened.has(binding.identifier) : GLOBAL_OBJECTS.has(root.name);
}

/**
 * Whether a parameter has a type of its own, written or taken from its default, and needs none
 * from where its function is passed.
 */
const typesItself = (param: t.Node) =>
  t.isAssignmentPattern(param) ||
  ('typeAnnotation' in param && t.isTSTypeAnnotation(param.typeAnnotation));

/**
 * Whether `any` can reach nothing in the body that refuses it: every call there takes anything;
 * no function in it leaves a parameter's type to where it is passed, as a callback handed to a
 * method of `any` gets no type from it, and its parameters become implicit `any`s, which strict
 * tsc refuses; no key that is not a literal looks a member up, as one that turns `any` makes the
 * member an implicit `any` as well; nothing is JSX, a tagged template or an import.
 */
function bodyTakesAny(path: NodePath<t.Function>, widened: ReadonlySet<t.Identifier>): boolean {
  let ok = true;
  path.traverse({
    ...OUTSIDE_DECORATORS,
    Function(inner) {
      if (!inner.node.params.every(typesItself)) {
        ok = false;
        inner.stop();
      }
    },
    'MemberExpression|OptionalMemberExpression'(
      member: NodePath<t.MemberExpression | t.OptionalMemberExpression>,
    ) {
      const { computed, property } = member.node;
      if (computed && !t.isStringLiteral(property) && !t.isNumericLiteral(property)) {
        ok = false;
        member.stop();
      }
    },
    'CallExpression|OptionalCallExpression|NewExpression'(
      call: NodePath<t.CallExpression | t.OptionalCallExpression | t.NewExpression>,
    ) {
      if (!takesAnything(call, widened)) {
        ok = false;
        call.stop();
      }
    },
    'TaggedTemplateExpression|JSXElement|JSXFragment|Import'(other: NodePath) {
      ok = false;
      other.stop();
    },
  });
  return ok;
}

/**
 * Names `typeof` reads, and string literal types such as `'save'` in `Store['save']`: a function
 * or method known by one of them gives its parameter types to other types, which `any` would
 * carry further than its body.
 */
function namesTypesRead(file: t.File): Set<string> {
  const names = new Set<string>();
  t.traverseFast(file.program, (node) => {
    if (t.isTSTypeQuery(node)) {
      let name: t.Node = node.exprName;
      while (t.isTSQualifiedName(name)) name = name.left;
      if (t.isIdentifier(name)) names.add(name.name);
    } else if (t.isTSLiteralType(node) && t.isStringLiteral(node.literal)) {
      names.add(node.literal.value);
    }
  });
  return names;
}

/** Whether the file writes `never` anywhere, as a slot `any` cannot go into. */
function mentionsNever(file: t.File): boolean {
  let found = false;
  t.traverseFast(file.program, (node) => {
    if (!t.isTSNeverKeyword(node)) return undefined;
    found = true;
    return t.traverseFast.stop;
  });
  return found;
}

/** Whether a function's own types are written once and seen only through it. */
function widenable(path: NodePath<t.Function>, read: ReadonlySet<string>): boolean {
  const node = path.node as Fn;
  const returns = t.isTSTypeAnnotation(node.returnType) ? node.returnType.typeAnnotation : null;
  if (!returns || t.isTSTypePredicate(returns) || t.isTSNeverKeyword(returns)) return false;
  // Not a constructor, getter or setter.
  if ('kind' in node && node.kind !== 'method') return false;
  const names = namesOf(path);
  if (names.some((name) => read.has(name))) return false;
  const members = path.parentPath?.node;
  const overloads = (m: t.Node) =>
    t.isTSDeclareMethod(m) && keyName(m.key, m.computed).some((name) => names.includes(name));
  if (t.isClassBody(members) && members.body.some(overloads)) return false;
  if (t.isFunctionDeclaration(node) && node.id) {
    const binding = path.parentPath?.scope.getBinding(node.id.name);
    if (!binding || isOverloaded(binding)) return false;
  }
  // Inferred from parameter types at every call, a type parameter would turn into `any` too.
  return !path.find((p) => Boolean((p.node as Fn).typeParameters));
}

/**
 * Parameters typed `any`, as code bases do once nobody wants to fix a type error any more:
 * `price: number` becomes `price: any`. Types are gone at run time, and `any` goes anywhere a
 * type goes but into `never`. So only in a file that writes no `never`, only where every call in
 * the body takes anything (see takesAnything), and only in functions that say what they return,
 * so callers get what they got: none whose return type is a predicate or an assertion, which
 * tsc reads as written; none with overloads or type parameters; none whose types `typeof` hands
 * to other types; nothing in a decorated class (see typeSlots). Where tsc refuses names nobody
 * reads, a parameter keeps a type that would be read nowhere else. Nor where a directive stands
 * above a line of the function or a call to it, which `any` could make no error any more.
 */
/**
 * The parameters of a function that may turn `any`: all of them annotated where types may
 * change, the function widenable, none of its names under a `@ts-` directive (`kept`), and the
 * body passing them on to something that takes anything.
 */
function planFor(
  path: NodePath<t.Function>,
  open: ReadonlySet<t.Node>,
  read: ReadonlySet<string>,
  kept: ReadonlySet<string>,
): Plan | undefined {
  const targets = path.node.params.flatMap((p) => annotated(p) ?? []);
  if (targets.length === 0 || !targets.every((target) => open.has(target))) return undefined;
  if (!widenable(path, read)) return undefined;
  if (kept.size && (namesOf(path).some((n) => kept.has(n)) || holdsDirective(path.node)))
    return undefined;
  return bodyTakesAny(path, boundBy(targets)) ? { path, targets } : undefined;
}

/** Every function of the file whose parameters may turn `any`, outside decorators. */
function plansIn(file: t.File, program: NodePath<t.Program>): Plan[] {
  const read = namesTypesRead(file);
  const kept = namesUnderDirectives(file.program);
  // What carries a type typeSlots lets change: nothing in a decorated class or a namespace.
  const open = new Set<t.Node>();
  for (const { parent } of typeSlots(file, t.isTSTypeAnnotation)) open.add(parent);
  const plans: Plan[] = [];
  program.traverse({
    ...OUTSIDE_DECORATORS,
    Function(path) {
      const plan = planFor(path, open, read, kept);
      if (plan) plans.push(plan);
    },
  });
  return plans;
}

/**
 * Where tsc refuses names nobody reads: the parameters of a plan that may still turn `any`,
 * those whose annotations are not all that reads a type name, given the annotations `gone`
 * already, and every annotation gone after them; undefined when the function then no longer
 * takes `any`.
 */
function keepingReads(
  { path, targets }: Plan,
  reads: TypeReads,
  gone: ReadonlySet<t.Node>,
): { widen: Target[]; gone: Set<t.Node> } | undefined {
  const after = new Set(gone);
  const widen = targets.filter((target) => {
    const annotation = target.typeAnnotation as t.Node;
    if (reads.leavesUnread(annotation, after)) return false;
    after.add(annotation);
    return true;
  });
  // With fewer parameters `any`, fewer calls in the body take anything.
  const fewer = widen.length < targets.length;
  if (fewer && (widen.length === 0 || !bodyTakesAny(path, boundBy(widen)))) return undefined;
  return { widen, gone: after };
}

export const anyTypes: Transform = {
  id: 'any-types',
  run(ctx) {
    if (!ctx.typed || mentionsNever(ctx.file)) return 0;
    const { program } = ctx;
    const plans = plansIn(ctx.file, program);
    const reads = ctx.refused.size > 0 ? new TypeReads(program) : undefined;
    /** The annotations taken away so far. */
    let gone = new Set<t.Node>();
    let changes = 0;
    for (const plan of plans) {
      if (!ctx.rng.chance(ctx.tuning.anyTypes)) continue;
      const allowed = reads ? keepingReads(plan, reads, gone) : { widen: plan.targets, gone };
      if (!allowed) continue;
      gone = allowed.gone;
      for (const target of allowed.widen) {
        const any = t.isRestElement(target) ? t.tsArrayType(t.tsAnyKeyword()) : t.tsAnyKeyword();
        target.typeAnnotation = t.tsTypeAnnotation(any);
        changes++;
      }
    }
    return changes;
  },
};
