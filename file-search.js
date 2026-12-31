import { readdir } from 'node:fs/promises';
import { basename, relative, resolve, sep } from 'node:path';
import { isSensitiveBasename, isSensitivePath, isWindowsUnsafePath, realPath, resolveAllowTempRoots } from './security-paths.js';

export const SEARCH_SKIPPED_DIRECTORIES = new Set(['.git', '.hg', '.svn', 'node_modules', '.next', 'dist', 'build', 'coverage', '.cache', '.turbo', 'vendor', 'target', 'out', '__pycache__', '.venv', 'venv', 'bin', 'obj', 'pods', 'deriveddata']);

const MAX_SEARCH_VISITED = 15000;

function isInside(path, root) {
  const a = process.platform === 'win32' ? path.toLowerCase() : path;
  const b = process.platform === 'win32' ? root.toLowerCase() : root;
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
}

function isSkippedDirectoryName(name) {
  const cleaned = String(name || '').replace(/[. ]+$/g, '').toLowerCase();
  return !cleaned || cleaned.startsWith('.') || SEARCH_SKIPPED_DIRECTORIES.has(cleaned);
}

export function isSafeSearchRelativePath(relPath, { isDirectory = false } = {}) {
  if (typeof relPath !== 'string') return false;
  if (!relPath || /[\u0000-\u001f\u007f]/.test(relPath)) return false;
  if (relPath.startsWith('/') || relPath.startsWith('\\') || /^[A-Za-z]:/.test(relPath)) return false;
  if (isWindowsUnsafePath(relPath)) return false;
  const raw = relPath.replace(/\\/g, '/').trim();
  if (!raw || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return false;
  const parts = raw.split('/').filter(Boolean);
  if (!parts.length) return false;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    const trimmed = part.replace(/[. ]+$/g, '');
    const lower = trimmed.toLowerCase();
    if (!trimmed || trimmed === '.' || trimmed === '..') return false;
    if (SEARCH_SKIPPED_DIRECTORIES.has(lower)) return false;
    if ((i < parts.length - 1 || isDirectory) && trimmed.startsWith('.')) return false;
  }
  const leaf = parts.at(-1);
  if (isSensitiveBasename(leaf)) return false;
  return true;
}

function validateWorkspaceRoot(root, options = {}) {
  const allowedRoots = options.allowedRoots || [];
  const rawRoot = String(root || '');
  if (isWindowsUnsafePath(rawRoot)) throw new Error('Workspace path is outside allowed roots');
  const resolvedRoot = resolve(rawRoot);
  const lexicalBoundaries = allowedRoots.map(path => resolve(path));
  const boundaries = [];
  for (const path of lexicalBoundaries) {
    try {
      const canon = realPath(path);
      if (!boundaries.includes(canon)) boundaries.push(canon);
    } catch { /* Ignore unavailable roots individually. */ }
  }
  if (allowedRoots.length && !boundaries.length) throw new Error('Workspace path is outside allowed roots');
  if (lexicalBoundaries.length && !lexicalBoundaries.some(boundary => isInside(resolvedRoot, boundary)) && !boundaries.some(boundary => isInside(resolvedRoot, boundary))) {
    throw new Error('Workspace path is outside allowed roots');
  }
  const workspace = realPath(resolvedRoot);
  if (boundaries.length && !boundaries.some(boundary => isInside(workspace, boundary))) throw new Error('Workspace path is outside allowed roots');
  const canonicalAllowTempRoots = resolveAllowTempRoots(options.allowTempRoots || []);
  if (isSensitivePath(workspace, { canonicalAllowTempRoots })) throw new Error('Workspace path is restricted');
  return { workspace, canonicalAllowTempRoots };
}

export function resolveSafeSearchWorkspace(root, options = {}) {
  return validateWorkspaceRoot(root, options);
}

const COMMON_ENTRY_FILES = ['readme.md', 'package.json', 'agents.md', 'cargo.toml', 'pyproject.toml', 'go.mod', 'index.html', 'tsconfig.json'];

export async function searchWorkspaceFiles(root, query, options = {}) {
  const limit = Math.max(1, Math.min(options.limit || 30, 100));
  const needle = String(query || '').trim().slice(0, 256).toLowerCase();
  const { workspace, canonicalAllowTempRoots } = validateWorkspaceRoot(root, options);

  if (!needle) {
    if (!options.includeEmpty) return [];
    let entries = [];
    try { entries = await readdir(workspace, { withFileTypes: true }); }
    catch { return []; }
    const results = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = resolve(workspace, entry.name);
      if (!isInside(fullPath, workspace)) continue;
      if (entry.isDirectory()) {
        if (isSkippedDirectoryName(entry.name) || isSensitivePath(fullPath, { canonicalAllowTempRoots })) continue;
        results.push({ path: entry.name, kind: 'folder' });
      } else if (entry.isFile() && !isSensitiveBasename(entry.name) && !isSensitivePath(fullPath, { canonicalAllowTempRoots })) {
        results.push({ path: entry.name, kind: 'file' });
      }
    }
    const rank = item => {
      const lower = item.path.toLowerCase();
      const idx = COMMON_ENTRY_FILES.indexOf(lower);
      if (idx >= 0) return idx;
      return item.kind === 'file' ? 20 : 30;
    };
    return results.sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path)).slice(0, limit);
  }

  const matches = [];
  const queue = [workspace];
  let head = 0;
  let visited = 0;
  while (head < queue.length && visited < MAX_SEARCH_VISITED) {
    const directory = queue[head++];
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); }
    catch { continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (++visited > MAX_SEARCH_VISITED) break;
      if (entry.isSymbolicLink()) continue;
      const fullPath = resolve(directory, entry.name);
      if (!isInside(fullPath, workspace)) continue;
      const relativePath = relative(workspace, fullPath).split(sep).join('/');
      if (entry.isDirectory()) {
        if (isSkippedDirectoryName(entry.name) || isSensitivePath(fullPath, { canonicalAllowTempRoots })) continue;
        queue.push(fullPath);
        if (entry.name.toLowerCase().includes(needle) || relativePath.toLowerCase().includes(needle)) matches.push({ path: relativePath, kind: 'folder' });
      } else if (entry.isFile()) {
        if (!(entry.name.toLowerCase().includes(needle) || relativePath.toLowerCase().includes(needle))) continue;
        if (isSensitiveBasename(entry.name) || isSensitivePath(fullPath, { canonicalAllowTempRoots })) continue;
        matches.push({ path: relativePath, kind: 'file' });
      }
    }
  }
  const score = item => {
    const name = basename(item.path).toLowerCase();
    if (name === needle) return 0;
    if (name.startsWith(needle)) return 1;
    if (name.includes(needle)) return 2;
    return 3;
  };
  return matches.sort((a, b) => score(a) - score(b) || a.path.length - b.path.length || a.path.localeCompare(b.path)).slice(0, limit);
}
