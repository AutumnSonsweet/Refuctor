/**
 * Decorated TypeScript, as Angular and NestJS write it. With `emitDecoratorMetadata`, tsc turns
 * the types of a decorated class's constructor parameters and members into values the framework
 * reads at run time, so the engine leaves every decorated thing, and those, as they were, while
 * it messes up the rest of the file. Decorators themselves stay exactly as written, the names
 * and literals they are handed and the functions they are given included. Stripping cannot run
 * decorators, so no test runs the code; these checks stand in for one, with typecheck.test.ts.
 */
import { generate } from '@babel/generator';
import * as t from '@babel/types';
import { expect, it } from 'vitest';
import { parseSnippet } from '../../src/engine/ast.ts';
import {
  LEVELS,
  type Locale,
  refuctor,
  SCRIPT_TRANSFORM_IDS,
  TYPESCRIPT_TRANSFORM_IDS,
} from '../../src/engine/index.ts';
import { toJavaScript } from '../../src/engine/strip.ts';
import { DECORATED } from './typed-fixtures.ts';

const SEEDS = [1, 2, 3];
const LOCALES: Locale[] = ['zh', 'en'];

const text = (node: t.Node | null | undefined): string =>
  node ? generate(node, { comments: false, compact: true }).code : '';

/** `: T` for a type annotation, which Babel prints only inside what it annotates. */
const typeText = (annotation: t.Node | null | undefined): string =>
  t.isTSTypeAnnotation(annotation) ? `:${text(annotation.typeAnnotation)}` : '';

/** A decorator as written, comments and all: the engine leaves every one exactly so. */
function decoratorText(decorator: t.Decorator): string {
  return `@${generate(decorator.expression).code}`;
}

function decoratorsOf(node: t.Node): string[] {
  return ('decorators' in node && node.decorators ? node.decorators : []).map(decoratorText);
}

/** A parameter as the metadata and the injector see it: its name only where they read it. */
function parameter(param: t.Node, named: boolean): string {
  const inner = t.isTSParameterProperty(param) ? param.parameter : param;
  const id = t.isAssignmentPattern(inner) ? inner.left : inner;
  const type = 'typeAnnotation' in id ? typeText(id.typeAnnotation as t.Node | null) : '';
  const optional = 'optional' in id && id.optional ? '?' : '';
  const bare = t.isIdentifier(id) ? id.name : text({ ...id, typeAnnotation: null } as t.Node);
  const name = named || decoratorsOf(param).length > 0 ? bare : '_';
  const modifiers = t.isTSParameterProperty(param)
    ? [param.accessibility ?? '', param.readonly ? 'readonly' : '']
    : [];
  return [...decoratorsOf(param), ...modifiers, name + optional + type].filter(Boolean).join(' ');
}

/** What a framework reads of one member of a decorated class. */
function member(node: t.Node): string {
  const decorators = decoratorsOf(node);
  if (t.isClassMethod(node) || t.isClassPrivateMethod(node)) {
    const ctor = t.isClassMethod(node) && node.kind === 'constructor';
    const params = node.params.map((p) => parameter(p, ctor));
    const kind = node.kind === 'get' || node.kind === 'set' ? `${node.kind} ` : '';
    const signature = `${kind}${text(node.key)}(${params.join(', ')})${typeText(node.returnType)}`;
    return [...decorators, signature].join(' ');
  }
  if (t.isClassProperty(node) || t.isClassAccessorProperty(node))
    return [...decorators, `${text(node.key)}${typeText(node.typeAnnotation)}`].join(' ');
  return node.type;
}

function isDecorated(cls: t.Class): boolean {
  return [cls, ...cls.body.body].some(
    (node) =>
      decoratorsOf(node).length > 0 ||
      ('params' in node && node.params.some((p) => decoratorsOf(p).length > 0)),
  );
}

/**
 * Each decorated class by name, with what a framework reads of it: its decorators first, then
 * each member.
 */
function decoratedShape(code: string): Map<string, string[]> {
  const parsed = parseSnippet(code, 'typescript');
  if (!parsed.ok) throw new Error(parsed.error.message);
  const shapes = new Map<string, string[]>();
  t.traverseFast(parsed.file, (node) => {
    if (t.isClass(node) && isDecorated(node))
      shapes.set(text(node.id), [decoratorsOf(node).join(' '), ...node.body.body.map(member)]);
  });
  return shapes;
}

it('reads decorators where Angular and NestJS put them, parameters included', () => {
  const nest = decoratedShape(DECORATED.nest as string);
  const angular = decoratedShape(DECORATED.angular as string);
  expect([...nest.keys()]).toEqual([
    'CreateCatDto',
    'CatsRepository',
    'CatsService',
    'ApiKeyGuard',
    'CatsController',
    'MixinRoleGuard',
  ]);
  expect([...angular.keys()]).toEqual(['CounterStore', 'CounterComponent', 'AppComponent']);
  expect(nest.get('CatsService')).toContain(
    'constructor(@Inject(CATS_LIMIT) private readonly limit:number, repository:CatsRepository)',
  );
  expect(nest.get('CatsController')).toContain(
    "@Get(':age') older(@Param('age') age:string, @Query('limit') limit?:string):string[]",
  );
  expect(angular.get('CounterComponent')).toContain('@Input() set start(_:number)');
});

it('messes up decorated files, and keeps decorated things and the types tsc emits for them', () => {
  for (const [name, code] of Object.entries(DECORATED)) {
    const before = decoratedShape(code);
    for (const level of LEVELS)
      for (const locale of LOCALES)
        for (const seed of SEEDS) {
          const where = `${name} at ${level} (${locale}) seed ${seed}`;
          const result = refuctor(code, { level, locale, seed }, 'typescript');
          if (!result.ok) throw new Error(result.error.message);
          expect(result.code, where).not.toBe(code);
          const after = decoratedShape(result.code);
          expect([...after.keys()], where).toEqual([...before.keys()]);
          for (const [cls, shape] of before)
            expect(after.get(cls), `${where}: ${cls}`).toEqual(expect.arrayContaining(shape));
        }
  }
});

it('leaves every decorator, and the types tsc emits for them, as written, with each mess alone', () => {
  const decorators = (code: string) => {
    const parsed = parseSnippet(code, 'typescript');
    if (!parsed.ok) throw new Error(parsed.error.message);
    const found: string[] = [];
    t.traverseFast(parsed.file, (node) => {
      if (t.isDecorator(node)) found.push(decoratorText(node));
    });
    return found;
  };
  for (const [name, code] of Object.entries(DECORATED)) {
    const before = decorators(code);
    const shape = decoratedShape(code);
    const ids = [...SCRIPT_TRANSFORM_IDS, ...TYPESCRIPT_TRANSFORM_IDS];
    for (const only of ids) {
      const skip = ids.filter((id) => id !== only);
      for (const locale of LOCALES)
        for (const seed of SEEDS) {
          const result = refuctor(code, { level: 'summit', locale, seed, skip }, 'typescript');
          if (!result.ok) throw new Error(result.error.message);
          const where = `${name}, ${only} (${locale}) seed ${seed}`;
          expect(decorators(result.code), where).toEqual(before);
          const after = decoratedShape(result.code);
          for (const [cls, members] of shape)
            expect(after.get(cls), `${where}: ${cls}`).toEqual(expect.arrayContaining(members));
        }
    }
  }
});

it('says decorated code cannot run with its types stripped', () => {
  for (const code of Object.values(DECORATED))
    expect(toJavaScript(code)).toEqual({ ok: false, problem: 'decorator' });
});
