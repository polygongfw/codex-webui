import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { basename, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { realPath } from './security-paths.js';

const run = promisify(execFile);
const MAX_PROJECT_PAGES = 50;
const MAX_CACHE_ENTRIES = 500;
const MAX_HINT_ENTRIES = 500;

const normalizeCase = value => process.platform === 'win32' ? value.toLowerCase() : value;

const pathKey = value => {
  const resolved = resolve(value);
  return normalizeCase(resolved);
};

const canonicalPathKey = value => {
  try { return normalizeCase(realPath(resolve(value))); }
  catch { return pathKey(value); }
};

async function repository(cwd) {
  try {
    const path = await realpath(cwd);
    const git = async (...args) => (await run('git', args, {cwd: path, timeout: 1500, maxBuffer: 256 * 1024})).stdout.trim();
    const [root, common] = (await git('rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir')).split(/\r?\n/);
    if (!root || !common) return null;
    const origin = await git('config', '--get', 'remote.origin.url').catch(() => '');
    return {common, origin, folder: basename(root), subdir: relative(root, path)};
  } catch {
    return null;
  }
}

function matchProject(repo, candidates, hint) {
  if (!repo) return null;
  const repoCommon = normalizeCase(repo.common);
  const shared = candidates.filter(({git}) => git?.common && normalizeCase(git.common) === repoCommon);
  const regular = shared.filter(candidate => !candidate.managed);
  let matches = regular.length ? regular : shared;
  if (!matches.length && repo.origin) {
    matches = candidates.filter(({git, managed}) => !managed && git?.origin === repo.origin);
  }
  let best = null, score = Infinity;
  for (const {project, git, managed} of matches) {
    const sameFolder = normalizeCase(repo.folder) === normalizeCase(git.folder);
    let rank = 5;
    if (normalizeCase(git.subdir) === normalizeCase(repo.subdir)) rank = sameFolder ? 0 : 1;
    else if (project.id === hint) rank = 2;
    else if (!git.subdir) rank = sameFolder ? 3 : 4;
    if (rank < score) {
      best = project;
      score = rank;
    } else if (managed && rank === score && project.id !== best?.id) {
      best = null;
    }
  }
  return best;
}

export function createSidebarProjects(request, readRepo = repository) {
  let listing = null, expires = 0;
  const cache = new Map(), hints = new Map();

  async function listProjects() {
    const projects = [];
    const seenCursors = new Set();
    let cursor;
    let pages = 0;
    do {
      if (cursor) {
        if (seenCursors.has(cursor) || pages >= MAX_PROJECT_PAGES) break;
        seenCursors.add(cursor);
      }
      pages += 1;
      const page = await request('project/list', {limit: 100, cursor});
      if (Array.isArray(page?.data)) projects.push(...page.data);
      cursor = page?.nextCursor || null;
    } while (cursor);
    return projects;
  }

  async function group(threads, codexHome) {
    if (!Array.isArray(threads) || !threads.length) return threads || [];
    const now = Date.now();
    if (now >= expires) {
      expires = now + 60000;
      listing = listProjects().catch(() => {
        // Short cooldown on transient errors instead of caching empty for 60s.
        expires = Math.min(expires, Date.now() + 3000);
        return [];
      });
      for (const [path, entry] of cache) if (entry.expires <= now) cache.delete(path);
    }
    const projects = await listing;
    if (!projects.length) return threads;
    const byId = new Map(projects.map(project => [project.id, project]));
    const byPath = new Map();
    const resolvedByKey = new Map();
    for (const project of projects) {
      if (!Array.isArray(project?.roots)) continue;
      for (const entry of project.roots) {
        if (!entry?.path) continue;
        const key = canonicalPathKey(entry.path);
        if (!byPath.has(key)) byPath.set(key, project);
        if (!resolvedByKey.has(key)) resolvedByKey.set(key, resolve(entry.path));
      }
    }
    const worktrees = canonicalPathKey(resolve(codexHome, 'worktrees')) + sep;
    const pending = new Set();
    const rows = threads.map(thread => {
      const path = thread.cwd && canonicalPathKey(thread.cwd);
      const rawPath = thread.cwd && resolve(thread.cwd);
      const projectless = thread.projectless || thread.workspaceKind === 'projectless';
      const project = byId.get(thread.projectId) || (!projectless && byPath.get(path));
      const lookup = !project && !projectless && path?.startsWith(worktrees);
      if (lookup) {
        pending.add(path);
        resolvedByKey.set(path, rawPath);
      }
      return {thread, path, project, lookup};
    });
    const candidates = [];
    if (pending.size) {
      for (const key of byPath.keys()) pending.add(key);
      const keys = [...pending];
      const metadata = new Map();
      async function worker() {
        while (keys.length) {
          const key = keys.pop();
          const fsPath = resolvedByKey.get(key) || key;
          const existing = cache.get(key);
          if (!existing || existing.expires <= now) {
            const pendingValue = Promise.resolve().then(() => readRepo(fsPath)).catch(() => null);
            cache.set(key, {expires: now + 180000, value: pendingValue});
            while (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
          }
          metadata.set(key, await cache.get(key).value);
        }
      }
      await Promise.all(Array.from({length: 4}, worker));
      for (const [key, project] of byPath) {
        candidates.push({project, git: metadata.get(key), managed: key.startsWith(worktrees)});
      }
      for (const row of rows) {
        if (!row.lookup) continue;
        const hint = hints.get(row.thread.id);
        const git = metadata.get(row.path);
        row.project = git ? matchProject(git, candidates, hint) : byId.get(hint);
        if (row.project) {
          hints.delete(row.thread.id);
          hints.set(row.thread.id, row.project.id);
          while (hints.size > MAX_HINT_ENTRIES) hints.delete(hints.keys().next().value);
        }
      }
    }
    return rows.map(({thread, project}) => project
      ? {...thread, sidebarProject: {id: project.id, name: project.name}}
      : thread);
  }

  return {group, invalidate() { expires = 0; hints.clear(); cache.clear(); }};
}
