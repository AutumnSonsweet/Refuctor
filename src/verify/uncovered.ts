/**
 * The files of a project a run changed that no check covers, by language. A check of a
 * language, its tests, its entries called or its builds compared, is taken to cover every changed
 * file in it: which files the check reaches is not worked out.
 */
import type { ProjectResult } from '../engine/types.ts';
import { type LanguageId, projectLanguageOf } from '../languages.ts';

/** The changed files of each language `covered` says nothing checked, by their paths now. */
export function uncoveredChanges(
  result: ProjectResult,
  covered: (language: LanguageId) => boolean,
): Map<LanguageId, string[]> {
  const out = new Map<LanguageId, string[]>();
  for (const file of result.files) {
    if (file.status === 'unchanged' || file.status === 'deleted') continue;
    const language = projectLanguageOf(file.path);
    if (!language || covered(language)) continue;
    const paths = out.get(language);
    if (paths) paths.push(file.path);
    else out.set(language, [file.path]);
  }
  return out;
}
