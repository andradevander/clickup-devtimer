/*
 * Rules deciding which editor events count as user activity (spec §2.2-B). Kept free of the VS Code
 * API so they can be unit-tested; the watcher maps VS Code events onto these inputs.
 */

/**
 * Document schemes whose changes are produced by the editor or extensions, not by typing. Note that
 * `vscode-remote` (SSH/WSL/containers) and `vscode-notebook-cell` are real user documents.
 */
const IGNORED_SCHEMES = new Set(['output', 'debug', 'git', 'gitfs', 'log']);

export function isIgnoredScheme(scheme: string): boolean {
  return IGNORED_SCHEMES.has(scheme);
}

export interface DocumentChangeInput {
  windowFocused: boolean;
  scheme: string;
  /** Whether the changed document is the one in the active editor. */
  isActiveEditorDocument: boolean;
  changeCount: number;
}

/**
 * Only edits to the active editor's document, while the window is focused, count. This ignores
 * formatters, AI agents or other tools editing files while the user is away.
 */
export function isUserDocumentChange(input: DocumentChangeInput): boolean {
  return (
    input.windowFocused &&
    input.isActiveEditorDocument &&
    input.changeCount > 0 &&
    !isIgnoredScheme(input.scheme)
  );
}

export interface SelectionChangeInput {
  windowFocused: boolean;
  /** `TextEditorSelectionChangeKind`; `undefined` when the selection was changed through the API. */
  kind: number | undefined;
}

export function isUserSelectionChange(input: SelectionChangeInput): boolean {
  return input.windowFocused && input.kind !== undefined;
}

/**
 * Folders whose files are written by tools (package managers, builds, test runs, caches, VCS), not
 * by someone working on the code. A watch build or dev server writing there must not keep the
 * timer running.
 */
const IGNORED_FOLDERS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'bower_components',
  'vendor',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.gradle',
  '.idea',
  '.vscode-test',
  '.cache',
  '.parcel-cache',
  '.turbo',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.angular',
  '.terraform',
  'dist',
  'out',
  'build',
  'target',
  'bin',
  'obj',
  'coverage',
  '.nyc_output',
  'logs',
  'tmp',
  'temp',
]);

const IGNORED_EXTENSIONS = ['.log', '.tmp', '.swp', '.swo', '.lock', '.pid', '.vsix'];

/**
 * Whether a file created, changed or deleted in the workspace counts as activity. This is how work
 * done by an AI agent (Claude Code, Copilot agent, Cursor...) keeps the timer running while the
 * user watches it, even with the window unfocused. Generated, cached and log files are ignored.
 *
 * @param relativePath path relative to the workspace folder, with `/` or `\` separators.
 */
export function isWorkspaceFileActivity(relativePath: string): boolean {
  const segments = relativePath.split(/[\\/]/).filter((segment) => segment.length > 0);
  const name = segments.at(-1)?.toLowerCase();
  if (name === undefined || name === '.ds_store') {
    return false;
  }
  if (segments.slice(0, -1).some((segment) => IGNORED_FOLDERS.has(segment.toLowerCase()))) {
    return false;
  }
  if (IGNORED_FOLDERS.has(name) || name.endsWith('~')) {
    return false;
  }
  return !IGNORED_EXTENSIONS.some((extension) => name.endsWith(extension));
}
