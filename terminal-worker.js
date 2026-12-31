import { existsSync, statSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import pty from 'node-pty';

const cwd = process.argv[2] || process.cwd();
const cols = Number(process.argv[3]) || 100;
const rows = Number(process.argv[4]) || 24;

function resolveShell() {
  if (process.platform === 'win32') {
    if (process.env.SHELL && /\.exe$/i.test(process.env.SHELL)) {
      try { if (statSync(process.env.SHELL).isFile()) return process.env.SHELL; } catch {}
    }
    return 'powershell.exe';
  }
  if (process.env.SHELL) return process.env.SHELL;
  return ['/bin/zsh', '/bin/bash', '/bin/sh'].find(candidate => existsSync(candidate)) || '/bin/sh';
}

const shell = resolveShell();
const args = process.platform === 'win32' ? [] : ['-l'];
const terminal = pty.spawn(shell, args, {
  name: 'xterm-256color',
  cols,
  rows,
  cwd,
  env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
});
const decoder = new StringDecoder('utf8');

process.stdin.on('error', () => {});
process.stdout.on('error', () => {
  try { terminal.kill(); } finally { process.exit(0); }
});

terminal.onData(data => {
  try { process.stdout.write(data); } catch {}
});
terminal.onExit(({ exitCode }) => process.exit(Number.isInteger(exitCode) ? exitCode : 0));
process.stdin.on('data', data => {
  try { terminal.write(decoder.write(data)); } catch {}
});
process.stdin.on('end', () => {
  try { terminal.kill(); } catch {}
});
process.on('message', message => {
  if (message?.type === 'resize') {
    try { terminal.resize(message.cols, message.rows); } catch {}
  }
});
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
  try { terminal.kill(); } finally { process.exit(0); }
});
