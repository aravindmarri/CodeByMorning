import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CheckSpec } from './types.js';

export interface Detection {
  stack: string[];
  checks: CheckSpec[];
  /** Instruction files an agent should respect (CLAUDE.md, AGENTS.md, ...). */
  instructionFiles: string[];
  ciFiles: string[];
  notes: string[];
}

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function nodePackageManager(root: string): string {
  if (existsSync(join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(root, 'yarn.lock'))) return 'yarn';
  if (existsSync(join(root, 'bun.lockb')) || existsSync(join(root, 'bun.lock'))) return 'bun';
  return 'npm';
}

/** Inspect a repository and propose the checks that describe "healthy" for it. */
export function detect(root: string): Detection {
  const stack: string[] = [];
  const checks: CheckSpec[] = [];
  const notes: string[] = [];
  const entries = listDir(root);

  const pkg = existsSync(join(root, 'package.json')) ? readJson(join(root, 'package.json')) : undefined;
  if (pkg) {
    const deps = { ...(pkg.dependencies as object | undefined), ...(pkg.devDependencies as object | undefined) } as Record<string, string>;
    const isTs = 'typescript' in deps || existsSync(join(root, 'tsconfig.json'));
    stack.push(isTs ? 'TypeScript' : 'JavaScript');
    if ('react' in deps) stack.push('React');
    if ('@angular/core' in deps) stack.push('Angular');
    if ('next' in deps) stack.push('Next.js');
    if ('vue' in deps) stack.push('Vue');
    const pm = nodePackageManager(root);
    const scripts = (pkg.scripts ?? {}) as Record<string, string>;
    const runScript = (name: string) => (name === 'test' ? `${pm} test` : `${pm} run ${name}`);
    if (scripts.build) checks.push({ id: 'build', name: 'Build', kind: 'build', command: runScript('build') });
    for (const name of ['typecheck', 'type-check', 'tsc']) {
      if (scripts[name]) {
        checks.push({ id: 'typecheck', name: 'Type check', kind: 'typecheck', command: runScript(name) });
        break;
      }
    }
    if (scripts.lint) checks.push({ id: 'lint', name: 'Lint', kind: 'lint', command: runScript('lint') });
    if (scripts.test && !/no test specified/.test(scripts.test)) {
      checks.push({ id: 'test', name: 'Tests', kind: 'test', command: runScript('test') });
    } else {
      notes.push('package.json has no usable "test" script; add one or configure checks so work can be verified.');
    }
    if (!existsSync(join(root, 'node_modules')) && Object.keys(deps).length > 0) {
      notes.push(`Dependencies are not installed in this checkout (run ${pm} install).`);
    }
  }

  const solution = entries.find((e) => e.endsWith('.sln') || e.endsWith('.slnx'));
  const hasCsproj = solution !== undefined || entries.some((e) => /\.(cs|fs|vb)proj$/.test(e)) || hasNestedProject(root);
  if (hasCsproj) {
    stack.push('.NET');
    // The name ends up in a command line, so only plain names are used. Without one, dotnet finds the solution itself.
    const named = solution !== undefined && SAFE_FILE_NAME.test(solution);
    if (solution !== undefined && !named) notes.push('The solution file has an unusual name, so the build and test commands do not name it. Configure checks if that picks the wrong project.');
    const target = solution !== undefined && named ? ` ${quoteIfNeeded(solution)}` : '';
    checks.push({ id: 'dotnet-build', name: 'Build', kind: 'build', command: `dotnet build${target} --nologo` });
    checks.push({ id: 'dotnet-test', name: 'Tests', kind: 'test', command: `dotnet test${target} --nologo` });
  }

  if (entries.some((e) => ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'pytest.ini', 'tox.ini'].includes(e))) {
    stack.push('Python');
    const pyproject = existsSync(join(root, 'pyproject.toml')) ? readFileSync(join(root, 'pyproject.toml'), 'utf8') : '';
    const usesPytest = /pytest/.test(pyproject) || existsSync(join(root, 'pytest.ini')) || existsSync(join(root, 'tests')) || existsSync(join(root, 'conftest.py'));
    checks.push({
      id: 'python-test',
      name: 'Tests',
      kind: 'test',
      command: usesPytest ? 'python -m pytest -q' : 'python -m unittest discover',
    });
    if (/\[tool\.ruff/.test(pyproject)) checks.push({ id: 'ruff', name: 'Lint', kind: 'lint', command: 'ruff check .' });
  }

  if (entries.includes('go.mod')) {
    stack.push('Go');
    checks.push({ id: 'go-build', name: 'Build', kind: 'build', command: 'go build ./...' });
    checks.push({ id: 'go-test', name: 'Tests', kind: 'test', command: 'go test ./...' });
  }

  if (entries.includes('Cargo.toml')) {
    stack.push('Rust');
    checks.push({ id: 'cargo-build', name: 'Build', kind: 'build', command: 'cargo build --quiet' });
    checks.push({ id: 'cargo-test', name: 'Tests', kind: 'test', command: 'cargo test' });
  }

  if (entries.includes('pom.xml')) {
    stack.push('Java (Maven)');
    checks.push({ id: 'maven-test', name: 'Tests', kind: 'test', command: 'mvn -q test' });
  } else if (entries.some((e) => e === 'build.gradle' || e === 'build.gradle.kts')) {
    stack.push('Java (Gradle)');
    const wrapper = existsSync(join(root, 'gradlew')) ? (process.platform === 'win32' ? 'gradlew.bat' : './gradlew') : 'gradle';
    checks.push({ id: 'gradle-test', name: 'Tests', kind: 'test', command: `${wrapper} test` });
  }

  if (entries.includes('Package.swift')) {
    stack.push('Swift');
    checks.push({ id: 'swift-build', name: 'Build', kind: 'build', command: 'swift build' });
    checks.push({ id: 'swift-test', name: 'Tests', kind: 'test', command: 'swift test' });
  }

  const instructionFiles = ['CLAUDE.md', 'AGENTS.md', '.claude/CLAUDE.md', 'CONTRIBUTING.md', '.cursorrules', '.github/copilot-instructions.md'].filter((f) => existsSync(join(root, f)));
  const ciFiles = listDir(join(root, '.github', 'workflows'))
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => `.github/workflows/${f}`);
  for (const f of ['.gitlab-ci.yml', 'azure-pipelines.yml', 'Jenkinsfile', '.circleci/config.yml']) {
    if (existsSync(join(root, f))) ciFiles.push(f);
  }

  if (stack.length === 0) notes.push('No known project type was detected. Configure checks in .codebymorning/config.json.');
  return { stack, checks: dedupe(checks), instructionFiles, ciFiles, notes };
}

function hasNestedProject(root: string): boolean {
  for (const dir of ['src', 'tests', 'test']) {
    for (const child of listDir(join(root, dir))) {
      if (/\.(cs|fs|vb)proj$/.test(child)) return true;
      if (listDir(join(root, dir, child)).some((f) => /\.(cs|fs|vb)proj$/.test(f))) return true;
    }
  }
  return false;
}

/** Letters, digits, spaces, dots, dashes and underscores: nothing a shell treats specially once quoted. */
const SAFE_FILE_NAME = /^[\w.][\w .-]*$/;

function quoteIfNeeded(name: string): string {
  return /\s/.test(name) ? `"${name}"` : name;
}

function dedupe(checks: CheckSpec[]): CheckSpec[] {
  const seen = new Set<string>();
  return checks.filter((c) => {
    if (seen.has(c.id)) {
      c.id = `${c.id}-${seen.size}`;
    }
    seen.add(c.id);
    return true;
  });
}
