/**
 * The global bag, as the JavaScript transforms keep it: one object at the top of the module,
 * `_G`, read and written like a dict, `_G["total"]`, where values go that should never have been
 * kept there. It goes right after the head, so it exists before any code of the file's own runs,
 * under the first of the names that occurs nowhere in the file: then no function can mean
 * anything else by it.
 *
 * What a call puts in the bag is its own, as its locals were, so each thread gets a bag of its
 * own: the bag's class extends `threading.local`. Its methods are lambdas, which no transform
 * writes statements into, so nothing that uses the bag ever runs inside them.
 */
import { fileUnitOf } from './blocks.ts';
import { addLinesToHead, moduleInHead } from './head.ts';
import type { PyContext } from './types.ts';

/**
 * The name of the module's bag, put in the module if it is not there yet. None when the project
 * has a module threading of its own, which `import threading` might find instead.
 */
export function bagFor(ctx: PyContext): string | undefined {
  if (ctx.bag.name) return ctx.bag.name;
  if (!ctx.analysis.importable('threading')) return undefined;
  const module = ctx.analysis.module;
  const imported = moduleInHead(ctx, 'threading') === 'threading';
  const threading = imported ? 'threading' : ctx.book.bind(module, ['threading', 'threading_']);
  const { bags, bagClasses } = ctx.pyPools.names;
  const holder = threading && ctx.book.bind(module, bagClasses);
  const name = holder && ctx.book.bind(module, bags);
  if (!threading || !holder || !name) return undefined;
  // Indented as the file is, with tabs in a file of tabs.
  const unit = fileUnitOf(ctx.source, ctx.root);
  addLinesToHead(ctx, [
    ...(imported ? [] : [`import threading as ${threading}`]),
    `class ${holder}(${threading}.local):`,
    `${unit}__getitem__ = lambda self, key: self.__dict__[key]`,
    `${unit}__setitem__ = lambda self, key, value: self.__dict__.__setitem__(key, value)`,
    `${unit}get = lambda self, key, default=None: self.__dict__.get(key, default)`,
    `${name} = ${holder}()`,
  ]);
  ctx.bag.name = name;
  return name;
}
