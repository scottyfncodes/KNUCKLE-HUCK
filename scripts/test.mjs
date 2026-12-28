// Bundles the headless tests with the esbuild that ships with Vite and runs them on Node's own test runner.
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'knuckle-'));
const outfile = join(dir, 'line.test.mjs');
await build({ entryPoints: ['scripts/line.test.ts'], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'error' });
const { status } = spawnSync(process.execPath, ['--test', outfile], { stdio: 'inherit' });
rmSync(dir, { recursive: true });
process.exit(status ?? 1);
