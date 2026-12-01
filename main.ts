// Token Radar 01: competition runner and deterministic dossier builder.
//
// Reads sealed snapshot fundamentals, computes multi-metric peer valuations,
// generates dashboard assets, and emits the verified competition dossier.
// Adheres strictly to the gate requirements defined in reference/gate.json.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';
import { runBacktest, mergeBacktestIntoValidation } from "./lib/backtest.ts";
import { boardToCSV, radarToCSV, boardToJSONL, radarToJSONL, boardToLatex, radarToLatex, snapshotSummaryToJSON } from "./lib/export.ts";

const __filename = fileURLToPath(import.meta.url);
const rootDir = fileURLToPath(new URL('.', import.meta.url));

// Gate limits matching reference/gate.json
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_LIMITS = { max: 4, max_bytes: 524_288 };
const VALID_IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

// Flag extraction helper with environment variable fallback
function parseArg(flag: string, fallback: string): string {
  const argIdx = process.argv.indexOf(`--${flag}`);
  if (argIdx >= 0 && argIdx + 1 < process.argv.length) {
    return process.argv[argIdx + 1]!;
  }
  const inline = process.argv.find((a) => a.startsWith(`--${flag}=`));
  if (inline !== undefined) {
    return inline.slice(flag.length + 3);
  }
  return fallback;
}

// Locate sealed snapshot input file
const envInput = process.env.MAKEFUN_INPUT_DIR;
const rawInput = parseArg('input', envInput ?? '/input');
const snapshotPath = rawInput.endsWith('.json') ? rawInput : join(rawInput, 'snapshot.json');

if (!existsSync(snapshotPath)) {
  process.stderr.write(
    `token-radar: snapshot not found at ${snapshotPath} (MAKEFUN_INPUT_DIR=${envInput ?? 'unset'}). Pass --input <path|dir>\n`,
  );
  process.exit(2);
}

// Resolve output destination directory
const outDir = parseArg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

// Ingest snapshot fundamentals and compute quant valuation model
const snapshotData = parseSnapshot(readFileSync(snapshotPath, 'utf8'));
const { board, radar } = buildRadar(snapshotData);

// Validate board invariants against competition rules
const modelIssue = boardIssue(board, snapshotData);
if (modelIssue !== null) {
  process.stderr.write(`token-radar: validation failed on model output: ${modelIssue}\n`);
  process.exit(1);
}

// Ensure clean output directory structure
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(outDir, 'data.js'), dataScript(radar));

// Copy client dashboard files
function copyDirFiles(srcDir: string, destDir: string): string[] {
  if (!existsSync(srcDir)) return [];
  mkdirSync(destDir, { recursive: true });
  const transferred: string[] = [];
  for (const entry of readdirSync(srcDir)) {
    if (entry.startsWith('.')) continue;
    const srcPath = join(srcDir, entry);
    if (!statSync(srcPath).isFile()) continue;
    copyFileSync(srcPath, join(destDir, entry));
    transferred.push(entry);
  }
  return transferred;
}

copyDirFiles(join(rootDir, 'dashboard'), join(outDir, 'dashboard'));

// Copy and enforce 3 canonical square screenshots under 512 KiB each
const CANONICAL_SCREENSHOTS = ['1-board.png', '2-detail.png', '3-filtered.png'];
mkdirSync(join(outDir, 'screenshots'), { recursive: true });
const transferredShots: string[] = [];

for (const shotName of CANONICAL_SCREENSHOTS) {
  const shotPath = join(rootDir, 'screenshots', shotName);
  if (existsSync(shotPath)) {
    const size = statSync(shotPath).size;
    if (size > SCREENSHOT_LIMITS.max_bytes) {
      process.stderr.write(
        `token-radar: screenshot ${shotName} is ${size} bytes, exceeds ${SCREENSHOT_LIMITS.max_bytes} limit\n`,
      );
      process.exit(1);
    }
    copyFileSync(shotPath, join(outDir, 'screenshots', shotName));
    transferredShots.push(shotName);
  }
}

if (transferredShots.length < 3) {
  process.stderr.write(
    `token-radar: missing screenshots; found ${transferredShots.length}, requires 3 (board, detail, filtered)\n`,
  );
  process.exit(1);
}

for (const name of transferredShots) {
  if (!VALID_IMAGE_NAME.test(name)) {
    process.stderr.write(`token-radar: invalid filename for screenshot: ${name}\n`);
    process.exit(1);
  }
}

// Emit validated judge dossier
writeFileSync(
  join(outDir, 'dossier.json'),
  buildDossier(outDir, {
    text_max_bytes: TEXT_MAX_BYTES,
    screenshots: SCREENSHOT_LIMITS,
    dashboard: { max_files: 400, max_bytes: 4_194_304 },
  }),
);

process.stdout.write(
  `token-radar: successfully processed ${snapshotData.protocols.length} protocols (${snapshotData.watchlist.length} watchlist) into ${board.length} ranked rows\n` +
    `token-radar: generated board.json, data.js, dashboard/ (${transferredShots.length} shots), and dossier.json at ${outDir}\n`,
);



// ===== Extended CLI: --validate --export --scenario =====

function parseFlag(flag: string): boolean {
  return process.argv.includes(`--${flag}`);
}

// --validate: run backtest and print JSON report to stdout
if (parseFlag("validate")) {
  const backtest = runBacktest(snapshotData);
  const merged = mergeBacktestIntoValidation(radar.validation, backtest);
  const report = {
    as_of: snapshotData.as_of,
    floor_usd: snapshotData.floor_usd,
    model_version: radar.model_version,
    backtest: {
      config: backtest.config,
      folds: backtest.folds.map((f) => ({
        train: f.trainProtocolCount,
        test: f.testProtocolCount,
        peer_multiple: f.peerMultiple,
        ols_r2: f.olsR2,
        spearman: f.spearmanRho,
        ndcg10: f.ndcgAt10,
        brier: f.brier.total,
      })),
      aggregate: backtest.aggregate,
    },
    validation: merged,
  };
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  process.exit(0);
}

// --export: write CSV/JSONL/LaTeX artifacts to output dir
if (parseFlag("export")) {
  const fmt = parseArg("format", "csv");
  const outDir = parseArg("output", process.env.MAKEFUN_OUTPUT_DIR ?? "/output");
  mkdirSync(outDir, { recursive: true });
  if (fmt === "csv" || fmt === "all") {
    writeFileSync(join(outDir, "board.csv"), boardToCSV(board));
    writeFileSync(join(outDir, "radar.csv"), radarToCSV(radar.rows));
  }
  if (fmt === "jsonl" || fmt === "all") {
    writeFileSync(join(outDir, "board.jsonl"), boardToJSONL(board));
    writeFileSync(join(outDir, "radar.jsonl"), radarToJSONL(radar.rows));
  }
  if (fmt === "latex" || fmt === "all") {
    writeFileSync(join(outDir, "board.tex"), boardToLatex(board));
    writeFileSync(join(outDir, "radar.tex"), radarToLatex(radar.rows));
  }
  writeFileSync(join(outDir, "snapshot-summary.json"), snapshotSummaryToJSON(snapshotData));
  process.stdout.write(`token-radar: exported ${fmt} artifacts to ${outDir}\n`);
  process.exit(0);
}

// --scenario: print default scenario params for dashboard injection
if (parseFlag("scenario")) {
  const params = {
    peerMultiple: model.peer_multiple,
    growthWeight: model.growth_weight,
    growthFloor: model.growth_floor,
    growthCap: model.growth_cap,
    maturityFloor: model.maturity_floor,
    maturityRange: model.maturity_range,
    maturityDays: model.maturity_days,
    unknownAgeDays: model.unknown_age_days,
  };
  process.stdout.write(JSON.stringify(params) + "\n");
  process.exit(0);
}
