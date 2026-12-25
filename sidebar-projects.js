import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { basename, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const pathKey = value => {
  const resolved = resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};

async function repository(cwd) {
  try {
    const path = await realpath(cwd);
    const git = async (...args) => (await run('git', args, {cwd: path, timeout: 1500})).stdout.trim();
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
  const shared = candidates.filter(({git}) => git?.common === repo.common);
  const regular = shared.filter(candidate => !candidate.managed);
  let matches = regular.length ? regular : shared;
  if (!matches.length && repo.origin) {
    matches = candidates.filter(({git, managed}) => !managed && git?.origin === repo.origin);
  }
  let best = null, score = Infinity;
  for (const {project, git, managed} of matches) {
    const sameFolder = repo.folder === git.folder;
    let rank = 5;
    if (git.subdir === repo.subdir) rank = sameFolder ? 0 : 1;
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
  let listing, expires = 0;
  const cache = new Map(), hints = new Map();

  async function listProjects() {
    const projects = [];
    let cursor;
    do {
      const page = await request('project/list', {limit: 100, cursor});
      projects.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);
    return projects;
  }

  async function group(threads, codexHome) {
    if (!threads.length) return threads;
    const now = Date.now();
    if (now >= expires) {
      expires = now + 30000;
      listing = listProjects().catch(() => []);
      for (const [path, entry] of cache) if (entry.expires <= now) cache.delete(path);
    }
    const projects = await listing;
    if (!projects.length) return threads;
    const byId = new Map(projects.map(project => [project.id, project]));
    const byPath = new Map();
    for (const project of projects) {
      for (const {path} of project.roots) {
        const key = pathKey(path);
        if (!byPath.has(key)) byPath.set(key, project);
      }
    }
    const worktrees = pathKey(resolve(codexHome, 'worktrees')) + sep;
    const pending = new Set();
    const resolvedByKey = new Map();
    for (const project of projects) {
      for (const {path} of project.roots) {
        const key = pathKey(path);
        if (!resolvedByKey.has(key)) resolvedByKey.set(key, resolve(path));
      }
    }
    const rows = threads.map(thread => {
      const path = thread.cwd && pathKey(thread.cwd);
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
          if (!cache.has(key) || cache.get(key).expires <= now) {
            cache.set(key, {expires: now + 60000, value: readRepo(fsPath)});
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
        if (row.project) hints.set(row.thread.id, row.project.id);
      }
    }
    return rows.map(({thread, project}) => project
      ? {...thread, sidebarProject: {id: project.id, name: project.name}}
      : thread);
  }

  return {group, invalidate() { expires = 0; hints.clear(); cache.clear(); }};
}
