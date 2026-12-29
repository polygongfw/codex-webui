const root = import.meta.dir;

const commands = [
  {
    name: "frontend",
    args: ["bun", "build", "public/app.js", "--target=browser", "--minify", "--outfile=public/app.bundle.js", "--watch", "--no-clear-screen"],
  },
  {
    name: "server",
    args: ["bun", "--watch", "--no-clear-screen", "server.ts"],
  },
];

// Build lazy runtime bundles once before starting watch processes.
await Promise.all([
  ["public/terminal-runtime.js", "public/terminal.bundle.js"],
  ["public/lottie-runtime.js", "public/lottie.bundle.js"],
  ["public/katex-runtime.js", "public/katex.bundle.js"],
].map(async ([entry, outfile]) => {
  const proc = Bun.spawn(["bun", "build", entry, "--target=browser", "--format=esm", "--minify", `--outfile=${outfile}`], {
    cwd: root,
    env: process.env,
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  });
  await proc.exited;
}));

const children = commands.map(command => ({
  ...command,
  process: Bun.spawn(command.args, {
    cwd: root,
    env: command.name === "server" ? { ...process.env, CODEX_WEBUI_SKIP_INITIAL_BUILD: "1" } : process.env,
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  }),
}));

let stopping = false;

async function stop(code: number) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.process.exitCode == null) child.process.kill("SIGTERM");
  }
  const killTimer = setTimeout(() => {
    for (const child of children) {
      if (child.process.exitCode == null) {
        try { child.process.kill("SIGKILL"); } catch {}
      }
    }
  }, 4000);
  await Promise.allSettled(children.map(child => child.process.exited));
  clearTimeout(killTimer);
  process.exit(code);
}

process.on("SIGINT", () => { void stop(0); });
process.on("SIGTERM", () => { void stop(0); });

const exited = await Promise.race(children.map(async child => ({
  name: child.name,
  code: await child.process.exited,
})));

if (!stopping) {
  console.error(`[codex-webui] ${exited.name} development process exited with code ${exited.code}`);
  await stop(exited.code || 1);
}
