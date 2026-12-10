import { describe, expect, it } from 'vitest';
import { PYTHON_KEPT, runnerEnv } from '../../src/verify/runner-env.ts';

describe('the environment of a runner', () => {
  const env = {
    Path: 'C:/bin',
    SystemRoot: 'C:/Windows',
    windir: 'C:/Windows',
    TEMP: 'C:/tmp',
    TZ: 'UTC',
    LC_ALL: 'C',
    USERPROFILE: 'C:/Users/me',
    GITHUB_TOKEN: 'secret',
    AWS_SECRET_ACCESS_KEY: 'secret',
    NODE_OPTIONS: '--require ./hook.js',
    PYTHONPATH: 'src',
    PYTHONSTARTUP: 'start.py',
  };

  it('keeps what programs need to start, by any spelling, and nothing else', () => {
    expect(runnerEnv(env)).toEqual({
      Path: 'C:/bin',
      SystemRoot: 'C:/Windows',
      windir: 'C:/Windows',
      TEMP: 'C:/tmp',
      TZ: 'UTC',
      LC_ALL: 'C',
      USERPROFILE: 'C:/Users/me',
    });
  });

  it("keeps Python's import path for Python, but none of its other variables", () => {
    const kept = runnerEnv(env, PYTHON_KEPT);
    expect(kept.PYTHONPATH).toBe('src');
    expect(kept).not.toHaveProperty('PYTHONSTARTUP');
    expect(kept).not.toHaveProperty('GITHUB_TOKEN');
  });
});
