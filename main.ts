// Token Radar 01 model runner and entrypoint.
//
// Reads sealed snapshot fundamentals, computes multi-metric peer-anchored valuations,
// builds non-speculative farm plans, generates dashboard data bundles,
// and outputs the exact required competition dossier structure.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** Scorer validation limits matching reference/gate.json */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** Parse CLI flag value or return default fallback */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

// Respect grader env vars: MAKEFUN_INPUT_DIR (dir), MAKEFUN_OUTPUT_DIR (dir)
const envInput = process.env.MAKEFUN_INPUT_DIR;
const inputArg = arg('input', envInput ?? '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: snapshot not found at ${inputFile} (env MAKEFUN_INPUT_DIR=${envInput ?? 'unset'}); provide --input <snapshot.json|dir> or mount /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: model produced invalid board: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

/** Copy regular files from directory `from` to directory `to`, ignoring hidden dotfiles */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
// Only copy canonical competition screenshots in exact deterministic order
const CANONICAL_SHOTS = ['1-board.png', '2-detail.png', '3-filtered.png'];
mkdirSync(join(out, 'screenshots'), { recursive: true });
const shots: string[] = [];
for (const s of CANONICAL_SHOTS) {
  const src = join(here, 'screenshots', s);
  if (existsSync(src)) {
    copyFileSync(src, join(out, 'screenshots', s));
    shots.push(s);
  }
}
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ contains ${shots.length} image(s); expected at least 3 (board, detail, filtered)\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: invalid screenshot filename ${name}: must match ^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$\n`);
    process.exit(1);
  }
}

// Build dossier summary for deterministic judge validation
writeFileSync(
  join(out, 'dossier.json'),
  buildDossier(out, {
    text_max_bytes: TEXT_MAX_BYTES,
    screenshots: SCREENSHOT_CAPS,
    dashboard: { max_files: 400, max_bytes: 4_194_304 },
  }),
);

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols processed, ${snapshot.watchlist.length} watchlist protocols evaluated, ${board.length} ranked rows generated (${radar.early_size} early, ${radar.live_size} live)\n` +
    `token radar: generated ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')} (3 files), ${join(out, 'screenshots')} (${shots.length} images), and ${join(out, 'dossier.json')}\n`,
);
