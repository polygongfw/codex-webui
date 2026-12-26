import { execFile, execFileSync } from 'node:child_process';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import { isDirectory, resolveBrowsePath } from './folder-service.js';

const execFileAsync = promisify(execFile);
const BRANCH_CACHE_TTL_MS = 10_000;
const branchCache = new Map();

function readBranchSync(cwd) {
  try {
    return execFileSync('git', ['branch', '--show-current'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    }).trim() || 'No branch';
  } catch {
    return 'No branch';
  }
}

async function readBranchAsync(cwd) {
  const now = Date.now();
  const cached = branchCache.get(cwd);
  if (cached && now - cached.at < BRANCH_CACHE_TTL_MS) return cached.branch;
  let branch = 'No branch';
  try {
    const { stdout } = await execFileAsync('git', ['branch', '--show-current'], {
      cwd,
      encoding: 'utf8',
      timeout: 2000,
      maxBuffer: 65536,
    });
    const trimmed = String(stdout || '').trim();
    if (trimmed) branch = trimmed;
  } catch { /* Non-git workspaces use the native empty-state label. */ }
  branchCache.set(cwd, { branch, at: now });
  if (branchCache.size > 200) branchCache.delete(branchCache.keys().next().value);
  return branch;
}

export function readWorkspaceContext(input, allowedRoots, { allowTempRoots = [] } = {}) {
  const cwd = resolveBrowsePath(input, allowedRoots, undefined, { allowTempRoots });
  if (!isDirectory(cwd)) throw new Error('Directory not found');
  const branch = readBranchSync(cwd);
  return { cwd, project: basename(cwd) || cwd, environment: 'Local', branch };
}

export async function readWorkspaceContextAsync(input, allowedRoots, { allowTempRoots = [] } = {}) {
  const cwd = resolveBrowsePath(input, allowedRoots, undefined, { allowTempRoots });
  if (!isDirectory(cwd)) throw new Error('Directory not found');
  const branch = await readBranchAsync(cwd);
  return { cwd, project: basename(cwd) || cwd, environment: 'Local', branch };
}
