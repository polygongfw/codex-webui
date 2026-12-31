import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isSafeSearchRelativePath, searchWorkspaceFiles } from "../file-search.js";

const roots: string[] = [];
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }); });

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "codex-webui-files-"));
  roots.push(root);
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(join(root, "node_modules", "hidden"), { recursive: true });
  await mkdir(join(root, ".git"), { recursive: true });
  await writeFile(join(root, "package.json"), "{}");
  await writeFile(join(root, "src", "package-helper.ts"), "export {};");
  await writeFile(join(root, "node_modules", "hidden", "package.json"), "{}");
  await writeFile(join(root, ".git", "config"), "secret");
  return root;
}

describe("workspace file mention search", () => {
  test("returns matching relative files while skipping generated and hidden directories", async () => {
    const root = await fixture();
    expect(await searchWorkspaceFiles(root, "pack", { allowedRoots: [root] })).toEqual([
      { path: "package.json", kind: "file" },
      { path: "src/package-helper.ts", kind: "file" },
    ]);
  });

  test("rejects roots outside the configured boundary", async () => {
    const root = await fixture();
    await expect(searchWorkspaceFiles(tmpdir(), "pack", { allowedRoots: [root] })).rejects.toThrow("outside allowed roots");
  });

  test("does not follow symlinks outside the workspace", async () => {
    const root = await fixture();
    const outside = await mkdtemp(join(tmpdir(), "codex-webui-outside-"));
    roots.push(outside);
    await writeFile(join(outside, "package-secret.txt"), "secret");
    await symlink(outside, join(root, "external"));
    const paths = (await searchWorkspaceFiles(root, "package", { allowedRoots: [root] })).map(item => item.path);
    expect(paths).not.toContain("external/package-secret.txt");
  });

  test("supports optional empty-query project file listing and rejects unsafe relative paths", async () => {
    const root = await fixture();
    expect(await searchWorkspaceFiles(root, "", { allowedRoots: [root], allowTempRoots: [tmpdir()] })).toEqual([]);
    const emptyItems = await searchWorkspaceFiles(root, "", { allowedRoots: [root], allowTempRoots: [tmpdir()], includeEmpty: true });
    expect(emptyItems.map(item => item.path)).toContain("package.json");
    expect(emptyItems.map(item => item.path)).not.toContain(".git");
    expect(emptyItems.map(item => item.path)).not.toContain("node_modules");
    expect(isSafeSearchRelativePath(".git/objects/pack/foo.idx")).toBe(false);
    expect(isSafeSearchRelativePath("NODE_MODULES/a.js")).toBe(false);
    expect(isSafeSearchRelativePath("DIST/bundle.js")).toBe(false);
    expect(isSafeSearchRelativePath(".git /config")).toBe(false);
    expect(isSafeSearchRelativePath("../secret.txt")).toBe(false);
    expect(isSafeSearchRelativePath("..\\secret.txt")).toBe(false);
    expect(isSafeSearchRelativePath("/etc/passwd")).toBe(false);
    expect(isSafeSearchRelativePath("C:\\Windows\\win.ini")).toBe(false);
    expect(isSafeSearchRelativePath(".vscode", { isDirectory: true })).toBe(false);
    expect(isSafeSearchRelativePath("src/app.js")).toBe(true);
    expect(isSafeSearchRelativePath("src/.env")).toBe(false);
  });
});
