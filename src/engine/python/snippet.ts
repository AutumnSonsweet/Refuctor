/**
 * The Python engine as it loads on its own, with tree-sitter and the grammar it needs: for one
 * snippet, as the snippet table hands it out the first time code is read as Python, and for a
 * project's Python files. Both come in one piece, as they share nearly all their code.
 */
import type { SnippetEngine } from '../../snippets.ts';
import { surveyPython } from '../../verify/python/survey.ts';
import type { ProjectEngine } from '../types.ts';
import { analyze } from './analysis.ts';
import { refuctorPython } from './index.ts';
import { parsePython } from './parse.ts';
import { refuctorPythonProject } from './project.ts';
import { loadPython, type PythonWasm } from './tree.ts';

export async function loadPythonProject(
  locate: (file: PythonWasm) => string,
): Promise<ProjectEngine> {
  await loadPython(locate);
  return refuctorPythonProject;
}

export async function loadPythonEngine(
  locate: (file: PythonWasm) => string,
): Promise<SnippetEngine> {
  await loadPython(locate);
  return {
    // Code the engine can work on: it parses, and its names can be told apart.
    reads: (source) => {
      const parsed = parsePython(source);
      return parsed.ok && analyze(parsed.source, parsed.root).ok;
    },
    refuctor: refuctorPython,
    survey: surveyPython,
  };
}
