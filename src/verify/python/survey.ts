/**
 * Describes how to call Python code: its module-level functions, a guess at each parameter's
 * shape, and the literals it mentions as likely inputs. Code that imports anything outside the
 * standard library, or from a package of its own, cannot run where Refuctor checks it.
 */
import { analyze } from '../../engine/python/analysis.ts';
import { parsePython } from '../../engine/python/parse.ts';
import { STDLIB_MODULES } from '../../engine/python/stdlib.ts';
import {
  fieldOf,
  importedModules,
  namedChildren,
  type PyNode,
  statementsOf,
  textOf,
  walk,
} from '../../engine/python/tree.ts';
import type { Entry, Survey } from '../types.ts';
import { isCollector, numberValue, parameterHints, stringValue } from './hints.ts';

/** Longer strings are prose, not values worth passing in. */
const MAX_LITERAL_LENGTH = 40;
/** Bigger numbers are ids or timestamps rather than thresholds, and make loops slow. */
const MAX_LITERAL_NUMBER = 1e6;

function needsInstalls(source: string, root: PyNode): boolean {
  let outside = false;
  walk(root, (node) => {
    if (node.type !== 'import_statement' && node.type !== 'import_from_statement') return;
    outside ||= importedModules(source, node).some((module) => !STDLIB_MODULES.has(module));
  });
  return outside;
}

/** Whether a parameter list has a keyword-only parameter without a default. */
function needsKeywords(parameters: PyNode | undefined): boolean {
  let keywordOnly = false;
  for (const param of parameters ? namedChildren(parameters) : []) {
    if (param.type === 'keyword_separator' || isCollector(param)) keywordOnly = true;
    else if (keywordOnly && (param.type === 'identifier' || param.type === 'typed_parameter'))
      return true;
  }
  return false;
}

/**
 * The functions a module defines at its top level, the last definition of each name, as the
 * module ends up holding them. Special names such as `__getattr__` are Python's to call, and a
 * function that needs keyword arguments cannot be called with generated positional ones.
 */
function definitions(source: string, root: PyNode): Map<string, PyNode> {
  const found = new Map<string, PyNode>();
  for (const statement of statementsOf(root)) {
    const fn =
      statement.type === 'decorated_definition' ? fieldOf(statement, 'definition') : statement;
    const name = fn?.type === 'function_definition' ? fieldOf(fn, 'name') : undefined;
    if (!fn || !name) continue;
    const text = textOf(source, name);
    found.delete(text);
    if (/^__.*__$/.test(text) || needsKeywords(fieldOf(fn, 'parameters'))) continue;
    found.set(text, fn);
  }
  return found;
}

/** A string that is a statement of its own does nothing: docstrings and the like. */
function standalone(node: PyNode): boolean {
  return node.parent?.type === 'expression_statement' && namedChildren(node.parent).length === 1;
}

function literalsOf(source: string, root: PyNode): { strings: string[]; numbers: number[] } {
  const strings = new Set<string>();
  const numbers = new Set<number>();
  walk(root, (node) => {
    const text = standalone(node) ? undefined : stringValue(source, node);
    if (text !== undefined && text.length <= MAX_LITERAL_LENGTH) strings.add(text);
    const number = numberValue(source, node);
    if (number !== undefined && Math.abs(number) <= MAX_LITERAL_NUMBER) numbers.add(number);
  });
  return { strings: [...strings], numbers: [...numbers] };
}

/**
 * What can be called in the code, with hints for its arguments. Code that imports more than the
 * standard library is left alone unless `packages` says the host's Python has what it imports.
 */
export function surveyPython(input: string, { packages = false } = {}): Survey {
  const parsed = parsePython(input);
  // Only code the engine has already read gets here, so this is a guard, not a verdict.
  if (!parsed.ok) return { ok: false, reason: 'no-entries' };
  const { source, root } = parsed;
  const analyzed = analyze(source, root);
  if (!analyzed.ok) return { ok: false, reason: 'no-entries' };
  if (!packages && needsInstalls(source, root)) return { ok: false, reason: 'imports' };
  const entries: Entry[] = [...definitions(source, root)].map(([name, fn]) => ({
    name,
    params: parameterHints(source, analyzed.analysis, fn),
  }));
  return { ok: true, mode: 'module', entries, ...literalsOf(source, root) };
}
