#!/usr/bin/env node
// Export a desensitized terminal-session log to an MP4, decoupled from the
// payment flow: this module only reads a saved session.txt and renders it
// with scripts/render-terminal-video.py (Python + Pillow + FFmpeg). It never
// talks to the wallet, the merchant, or the chain, so re-rendering after
// installing the export dependencies creates NO new transaction.
//
// Used by scripts/ai-task-demo.js (render step after a demo run) and as a
// standalone CLI:
//   npm run render:ai-task -- --run <runId>
//   node scripts/render-session-video.js <session.txt> <output.mp4> [title]
//
// Safety rules:
// - Dependencies (Python, Pillow, FFmpeg) are detected up front; a missing
//   one is reported with an install hint, the saved log path, and the exact
//   re-render command.
// - Rendering goes to a temporary file next to the target and is renamed
//   over it only on success, so a failed render never overwrites or
//   re-labels a previous video as the new run's result.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const VIDEO_TITLE = 'Allowance402 AI task demo (testnet, Horizon fee data)';
export const RENDER_SCRIPT = 'scripts/render-terminal-video.py';
export const DOCS_VIDEO = 'docs/ai-task-demo.mp4';
export const DOCS_MD = 'docs/ai-task-demo.md';

export const DEMO_HELP = `Usage: npm run demo:ai-task -- [--skip-render]

Runs the AI research-assistant task demo on Stellar testnet (real testnet
payments) and exports a desensitized session log, result record, markdown
report and terminal-session video.

Options:
  --skip-render   Run the payment flow only; do not render the video.
                  Equivalent to SKIP_RENDER=1. The session log is still
                  saved so the video can be rendered later with no new
                  transaction (see below).
  -h, --help      Show this help and exit (no payment is made).

Video export needs Python 3, Pillow and FFmpeg. If any is missing the demo
still runs, the log is saved under artifacts/ai-task/<runId>/, the previous
docs/ai-task-demo.mp4 is left untouched (and labelled as a previous run in
docs/ai-task-demo.md), and the exit code is 1. After installing the missing
dependency, render from the saved log without paying again:
  npm run render:ai-task -- --run <runId>

Exit codes: 0 = demo ok and video rendered (or rendering explicitly
skipped); 1 = demo ok but video not rendered/updated; other non-zero =
demo or usage failure.`;

export const RENDER_HELP = `Usage:
  npm run render:ai-task -- --run <runId> [--out <output.mp4>] [--no-docs]
  node scripts/render-session-video.js <session.txt> <output.mp4> [title]

Renders an already-saved, desensitized session log to an MP4. This only
reads the log: it makes no payment and creates no transaction.

Options:
  --run <runId>   Render artifacts/ai-task/<runId>/session.txt to
                  artifacts/ai-task/<runId>/ai-task-demo.mp4. On success,
                  if docs/ai-task-demo.md records this runId, the video is
                  also copied to docs/ai-task-demo.mp4 and its status line
                  is updated; otherwise docs/ is left untouched.
  --out <path>    Output MP4 path (overrides the --run default).
  --title <text>  Video title.
  --no-docs       Never touch docs/ai-task-demo.mp4 or docs/ai-task-demo.md.
  --dry-run       Detect dependencies and print the render command without
                  rendering.
  -h, --help      Show this help and exit.

Requires Python 3, Pillow and FFmpeg; missing dependencies are reported
with install hints. Exit codes: 0 = rendered (or dry-run), 2 = missing
dependency / usage / missing log, 1 = render failed. A failed render never
overwrites an existing output video.`;

// --- argument parsing (pure) ------------------------------------------------

const truthy = (v) => ['1', 'true', 'yes'].includes(String(v ?? '').trim().toLowerCase());

export function parseDemoArgs(argv = [], env = {}) {
  const opts = { help: false, skipRender: truthy(env.SKIP_RENDER) };
  for (const arg of argv) {
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--skip-render' || arg === '--no-render') opts.skipRender = true;
    else throw new Error(`unknown option: ${arg} (try --help)`);
  }
  return opts;
}

export function parseRenderArgs(argv = []) {
  const opts = {
    help: false, runId: null, outPath: null, title: VIDEO_TITLE,
    noDocs: false, dryRun: false, positional: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const takeValue = (name) => {
      const eq = arg.indexOf('=');
      if (eq >= 0) return arg.slice(eq + 1);
      if (i + 1 >= argv.length) throw new Error(`${name} needs a value`);
      i += 1;
      return argv[i];
    };
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--no-docs') opts.noDocs = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--run' || arg.startsWith('--run=')) opts.runId = takeValue('--run');
    else if (arg === '--out' || arg.startsWith('--out=')) opts.outPath = takeValue('--out');
    else if (arg === '--title' || arg.startsWith('--title=')) opts.title = takeValue('--title');
    else if (arg.startsWith('-')) throw new Error(`unknown option: ${arg} (try --help)`);
    else opts.positional.push(arg);
  }
  if (opts.positional.length > 3) throw new Error('too many positional arguments (try --help)');
  if (opts.runId && opts.positional.length > 0) {
    throw new Error('use either --run <runId> or <session.txt> <output.mp4>, not both');
  }
  if (!opts.help && !opts.runId && opts.positional.length < 2) {
    throw new Error('expected --run <runId> or <session.txt> <output.mp4> (try --help)');
  }
  if (opts.positional.length === 3) opts.title = opts.positional[2];
  return opts;
}

// --- run artifacts (pure path/record builders) ------------------------------

export function makeRunId(now = new Date(), suffix = randomBytes(3).toString('hex')) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `${stamp}-${suffix}`;
}

export function isValidRunId(runId) {
  return typeof runId === 'string'
    && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runId)
    && !runId.includes('..');
}

export function runPaths(runId) {
  if (!isValidRunId(runId)) throw new Error(`invalid runId: ${runId}`);
  const runDir = `artifacts/ai-task/${runId}`;
  return {
    runDir,
    sessionPath: `${runDir}/session.txt`,
    resultPath: `${runDir}/result.json`,
    videoPath: `${runDir}/ai-task-demo.mp4`,
  };
}

export const rerenderCommand = (runId) => `npm run render:ai-task -- --run ${runId}`;

/**
 * Desensitized result record for artifacts/ai-task/<runId>/result.json.
 * Fields are picked explicitly so tokens/secrets can never leak through.
 */
export function buildResultRecord({ runId, recordedAt, orders = [], dataset = null, video = {} }) {
  const paths = runPaths(runId);
  return {
    runId,
    recordedAt,
    network: 'stellar-testnet',
    asset: 'XLM',
    orders: orders.map((o) => ({
      scenario: o.scenario ?? null,
      orderId: o.orderId ?? null,
      decision: o.decision ?? null,
      status: o.status ?? null,
      amountMinor: o.amountMinor ?? null,
      hash: o.hash ?? null,
    })),
    dataset: dataset ? {
      name: dataset.dataset ?? null,
      available: dataset.available ?? null,
      sourceUrl: dataset.source?.url ?? null,
      generatedAt: dataset.generatedAt ?? null,
      count: dataset.count ?? null,
      medianFeeStroops: dataset.medianFeeStroops ?? null,
    } : null,
    sessionLog: paths.sessionPath,
    video: {
      status: video.status ?? 'pending',
      path: video.path ?? null,
      generatedAt: video.generatedAt ?? null,
      detail: video.detail ?? null,
    },
    rerenderCommand: rerenderCommand(runId),
  };
}

// --- dependency detection ----------------------------------------------------

export function pythonCandidates(platform = process.platform) {
  // Windows installs usually provide `py` (launcher) and/or `python`;
  // `python3` there is often a Microsoft Store stub. Elsewhere python3 first.
  if (platform === 'win32') {
    return [
      { command: 'py', argsPrefix: ['-3'] },
      { command: 'python', argsPrefix: [] },
      { command: 'python3', argsPrefix: [] },
    ];
  }
  return [
    { command: 'python3', argsPrefix: [] },
    { command: 'python', argsPrefix: [] },
  ];
}

const defaultRunner = (command, args) => spawnSync(command, args, { encoding: 'utf8' });
const firstLine = (r) => `${r?.stdout ?? ''}${r?.stderr ?? ''}`.trim().split('\n')[0] ?? '';

function installHints(missing, { platform, python }) {
  const hints = [];
  const pyDisplay = python ? [python.command, ...python.argsPrefix].join(' ') : 'python3';
  if (missing.includes('python')) {
    hints.push(platform === 'win32'
      ? 'python: install Python 3 from https://www.python.org/downloads/windows/ '
        + '(tick "Add python.exe to PATH") or run: winget install Python.Python.3.12'
      : platform === 'darwin'
        ? 'python: install Python 3, e.g.: brew install python3'
        : 'python: install Python 3, e.g.: sudo apt install python3 python3-pip '
          + '(or your distro equivalent)');
  }
  if (missing.includes('Pillow')) {
    hints.push(`Pillow: ${pyDisplay} -m pip install Pillow  (i.e. pip install Pillow)`);
  }
  if (missing.includes('ffmpeg')) {
    hints.push(platform === 'win32'
      ? 'ffmpeg: winget install Gyan.FFmpeg  (or: choco install ffmpeg), then reopen the terminal'
      : platform === 'darwin'
        ? 'ffmpeg: brew install ffmpeg'
        : 'ffmpeg: sudo apt install ffmpeg  (or your distro equivalent)');
  }
  return hints;
}

/**
 * Detect Python / Pillow / FFmpeg. `runner(command, args)` is injectable so
 * tests can simulate a fresh machine without touching the real environment.
 */
export function detectRenderDeps({ platform = process.platform, runner = defaultRunner } = {}) {
  let python = null;
  for (const candidate of pythonCandidates(platform)) {
    const r = runner(candidate.command, [...candidate.argsPrefix, '--version']);
    if (r && !r.error && r.status === 0) {
      python = { ...candidate, version: firstLine(r) };
      break;
    }
  }
  let pillow = { ok: false, version: null };
  if (python) {
    const r = runner(python.command, [
      ...python.argsPrefix, '-c', 'import PIL; print(PIL.__version__)',
    ]);
    if (r && !r.error && r.status === 0) pillow = { ok: true, version: firstLine(r) };
  }
  const ff = runner('ffmpeg', ['-version']);
  const ffmpeg = ff && !ff.error && ff.status === 0
    ? { ok: true, version: firstLine(ff) }
    : { ok: false, version: null };

  const missing = [];
  if (!python) missing.push('python');
  if (!pillow.ok) missing.push('Pillow');
  if (!ffmpeg.ok) missing.push('ffmpeg');
  return {
    ok: missing.length === 0,
    platform,
    python,
    pillow,
    ffmpeg,
    missing,
    hints: installHints(missing, { platform, python }),
  };
}

export function formatMissingDeps(deps, { sessionPath = null, rerender = null } = {}) {
  const lines = [
    `Video export dependencies missing: ${deps.missing.join(', ')}`,
    ...deps.hints.map((h) => `  - ${h}`),
  ];
  if (sessionPath) lines.push(`Desensitized session log saved at: ${sessionPath}`);
  if (rerender) {
    lines.push('After installing, render from the saved log (no new payment/transaction):');
    lines.push(`  ${rerender}`);
  }
  return lines.join('\n');
}

// --- rendering ----------------------------------------------------------------

export function buildRenderCommand({
  python, sessionPath, outPath, title = VIDEO_TITLE, scriptPath = RENDER_SCRIPT,
}) {
  return {
    command: python.command,
    args: [...python.argsPrefix, scriptPath, sessionPath, outPath, title],
  };
}

/**
 * Render sessionPath to outPath atomically: the Python renderer writes a
 * temp file beside the target; only a successful render replaces outPath.
 * Returns a status object instead of throwing for expected failures.
 */
export function renderSessionVideo({
  sessionPath,
  outPath,
  title = VIDEO_TITLE,
  platform = process.platform,
  runner = defaultRunner,
  scriptPath = RENDER_SCRIPT,
  dryRun = false,
} = {}) {
  if (!existsSync(sessionPath)) {
    return {
      ok: false, status: 'missing-session', exitCode: 2, deps: null, command: null,
      detail: `session log not found: ${sessionPath}`,
    };
  }
  const deps = detectRenderDeps({ platform, runner });
  const python = deps.python ?? pythonCandidates(platform)[0];
  const tmpPath = `${outPath}.tmp-${process.pid}.mp4`;
  const command = buildRenderCommand({ python, sessionPath, outPath: tmpPath, title, scriptPath });

  if (dryRun) {
    return {
      ok: true, status: 'dry-run', exitCode: 0, deps, command,
      detail: deps.ok ? null : `missing dependencies: ${deps.missing.join(', ')}`,
    };
  }
  if (!deps.ok) {
    return {
      ok: false, status: 'missing-deps', exitCode: 2, deps, command: null,
      detail: `missing dependencies: ${deps.missing.join(', ')}`,
    };
  }
  mkdirSync(dirname(outPath) || '.', { recursive: true });
  const r = runner(command.command, command.args);
  if (r && !r.error && r.status === 0 && existsSync(tmpPath)) {
    renameSync(tmpPath, outPath);
    return {
      ok: true, status: 'rendered', exitCode: 0, deps, command,
      stdout: (r.stdout ?? '').trim().replaceAll(tmpPath, outPath), detail: null,
    };
  }
  rmSync(tmpPath, { force: true });
  return {
    ok: false, status: 'render-failed', exitCode: 1, deps, command,
    detail: (r?.stderr || r?.error?.message || `renderer exited ${r?.status}`).trim().slice(-2000),
  };
}

// --- docs video-status line -----------------------------------------------------

const STATUS_START = '<!-- video-status:start -->';
const STATUS_END = '<!-- video-status:end -->';

/**
 * Markdown block stating exactly which run docs/ai-task-demo.mp4 shows.
 * Anything other than a successful render for this run says the video was
 * NOT updated and any existing file is from a previous run.
 */
export function videoStatusMarkdown({ status, runId, generatedAt = null, detail = null }) {
  const paths = runPaths(runId);
  const rerender = `\`${rerenderCommand(runId)}\``;
  let text;
  if (status === 'rendered') {
    text = `Video: [ai-task-demo.mp4](ai-task-demo.mp4) — rendered from run `
      + `\`${runId}\`${generatedAt ? ` at ${generatedAt}` : ''} from the desensitized `
      + `session log \`${paths.sessionPath}\` (repo-root-relative, gitignored) by `
      + `\`scripts/render-terminal-video.py\`. Re-render without a new payment: ${rerender}.`;
  } else {
    const why = status === 'skipped'
      ? 'rendering was skipped (--skip-render / SKIP_RENDER=1)'
      : status === 'missing-deps'
        ? `export dependencies are missing${detail ? ` (${detail})` : ''}`
        : `rendering failed${detail ? ` (${detail})` : ''}`;
    text = `Video: **not updated for run \`${runId}\`** — ${why}. `
      + 'Any existing [ai-task-demo.mp4](ai-task-demo.mp4) is from a previous run '
      + 'and does not show this run. The desensitized session log for this run is '
      + `saved at \`${paths.sessionPath}\` (repo-root-relative, gitignored); `
      + `render it later with no new payment/transaction: ${rerender}.`;
  }
  return `${STATUS_START}\n${text}\n${STATUS_END}`;
}

export function replaceVideoStatus(markdown, statusBlock) {
  const start = markdown.indexOf(STATUS_START);
  const end = markdown.indexOf(STATUS_END);
  if (start < 0 || end < start) return null;
  return markdown.slice(0, start) + statusBlock + markdown.slice(end + STATUS_END.length);
}

// --- CLI ------------------------------------------------------------------------

function updateResultRecord(resultPath, video) {
  if (!existsSync(resultPath)) return;
  try {
    const record = JSON.parse(readFileSync(resultPath, 'utf8'));
    record.video = { ...record.video, ...video };
    writeFileSync(resultPath, `${JSON.stringify(record, null, 2)}\n`);
  } catch { /* a corrupt record must not fail an otherwise good render */ }
}

/**
 * Standalone re-render CLI. Reads only the saved session log; there is no
 * payment code path here at all. Returns the process exit code.
 */
export function runRenderCli(argv = [], {
  platform = process.platform,
  runner = defaultRunner,
  cwd = process.cwd(),
  log = console.log,
  error = console.error,
  now = () => new Date(),
} = {}) {
  let opts;
  try {
    opts = parseRenderArgs(argv);
  } catch (err) {
    error(`Error: ${err.message}\n\n${RENDER_HELP}`);
    return 2;
  }
  if (opts.help) { log(RENDER_HELP); return 0; }

  let sessionPath; let outPath; let paths = null;
  if (opts.runId) {
    if (!isValidRunId(opts.runId)) { error(`Error: invalid runId: ${opts.runId}`); return 2; }
    paths = runPaths(opts.runId);
    sessionPath = paths.sessionPath;
    outPath = opts.outPath ?? paths.videoPath;
  } else {
    [sessionPath, outPath] = opts.positional;
    if (opts.outPath) outPath = opts.outPath;
  }
  const abs = (p) => resolve(cwd, p);
  const rerender = opts.runId
    ? rerenderCommand(opts.runId)
    : `npm run render:ai-task -- ${sessionPath} ${outPath}`;

  if (!existsSync(abs(sessionPath))) {
    error(`Error: session log not found: ${sessionPath}`);
    error(opts.runId
      ? 'Check the runId, or run `npm run demo:ai-task` first to create a run.'
      : 'Pass an existing desensitized session.txt (see --help).');
    return 2;
  }

  const result = renderSessionVideo({
    sessionPath: abs(sessionPath),
    outPath: abs(outPath),
    title: opts.title,
    platform,
    runner,
    scriptPath: join(dirname(fileURLToPath(import.meta.url)), 'render-terminal-video.py'),
    dryRun: opts.dryRun,
  });

  if (result.status === 'dry-run') {
    log(`Dry run — would execute: ${result.command.command} ${result.command.args.join(' ')}`);
    log(`Session log (read-only): ${sessionPath}`);
    log(`Output video: ${outPath}`);
    if (!result.deps.ok) error(formatMissingDeps(result.deps, { sessionPath, rerender }));
    log('No payment or transaction is made by rendering.');
    return 0;
  }
  if (result.status === 'missing-deps') {
    error(formatMissingDeps(result.deps, { sessionPath, rerender }));
    error(`Existing video (if any) was NOT updated: ${outPath}`);
    return result.exitCode;
  }
  if (!result.ok) {
    error(`Video render failed; existing video (if any) was NOT updated: ${outPath}`);
    if (result.detail) error(result.detail);
    error(`Session log kept at: ${sessionPath}\nRe-render later (no new payment):\n  ${rerender}`);
    return result.exitCode;
  }

  const generatedAt = now().toISOString();
  log(result.stdout || `Wrote ${outPath}`);
  log(`Rendered from saved log ${sessionPath} — no payment or transaction was made.`);
  if (paths) {
    updateResultRecord(abs(paths.resultPath), {
      status: 'rendered', path: outPath, generatedAt, detail: null,
    });
  }
  // Publish to docs/ only when the docs report records this exact run, so a
  // re-render of an older run can never be mislabelled as the documented one.
  if (opts.runId && !opts.noDocs && existsSync(abs(DOCS_MD))) {
    const md = readFileSync(abs(DOCS_MD), 'utf8');
    if (md.includes(opts.runId)) {
      if (outPath !== DOCS_VIDEO) copyFileSync(abs(outPath), abs(DOCS_VIDEO));
      const updated = replaceVideoStatus(md, videoStatusMarkdown({
        status: 'rendered', runId: opts.runId, generatedAt,
      }));
      if (updated) writeFileSync(abs(DOCS_MD), updated);
      log(`Updated ${DOCS_VIDEO} and the video status line in ${DOCS_MD} (run ${opts.runId}).`);
    } else {
      log(`${DOCS_MD} records a different run; docs video left untouched. `
        + `To publish this render explicitly: npm run render:ai-task -- --run ${opts.runId} --out ${DOCS_VIDEO}`);
    }
  }
  return 0;
}

const invokedDirectly = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  process.exitCode = runRenderCli(process.argv.slice(2));
}
