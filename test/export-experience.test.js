// Export / first-run experience (guide 05): dependency detection, skip
// render, per-run artifacts and log-only re-render. All process execution
// is injected (fake runner): no real Python/FFmpeg render, and crucially
// no payment or transaction is ever made by these tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildRenderCommand, buildResultRecord, detectRenderDeps,
  formatMissingDeps, isValidRunId, makeRunId, parseDemoArgs,
  parseRenderArgs, pythonCandidates, renderSessionVideo, rerenderCommand,
  replaceVideoStatus, runPaths, runRenderCli, videoStatusMarkdown,
} from '../scripts/render-session-video.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
const fail = (stderr = 'not found') => ({ status: 1, stdout: '', stderr });

/** Fake spawnSync: version probes + (optionally) a render that writes its
 *  output argument, exactly like render-terminal-video.py would. */
function fakeRunner({ python = true, pillow = true, ffmpeg = true, render = 'ok', calls = [] } = {}) {
  return (command, args) => {
    calls.push([command, ...args]);
    if (command === 'ffmpeg') return ffmpeg ? ok('ffmpeg version 6.1') : fail();
    if (args.includes('--version')) return python ? ok('Python 3.12.0') : fail();
    if (args.some((a) => a.includes('import PIL'))) return pillow ? ok('10.2.0') : fail('No module named PIL');
    if (render === 'ok') {
      writeFileSync(args.at(-2), 'NEW-VIDEO');
      return ok(`Wrote ${args.at(-2)}`);
    }
    return fail('renderer boom');
  };
}

const tmp = () => mkdtempSync(join(tmpdir(), 'a402-export-'));

// --- dependency detection ---------------------------------------------------

test('python candidates: win32 prefers py/python, elsewhere python3 first', () => {
  assert.deepEqual(pythonCandidates('win32').map((c) => c.command), ['py', 'python', 'python3']);
  assert.deepEqual(pythonCandidates('win32')[0].argsPrefix, ['-3']);
  assert.deepEqual(pythonCandidates('linux').map((c) => c.command), ['python3', 'python']);
  assert.deepEqual(pythonCandidates('darwin').map((c) => c.command), ['python3', 'python']);
});

test('detect: all present reports versions and uses py -3 on win32', () => {
  const calls = [];
  const deps = detectRenderDeps({ platform: 'win32', runner: fakeRunner({ calls }) });
  assert.equal(deps.ok, true);
  assert.deepEqual(deps.missing, []);
  assert.equal(deps.python.command, 'py');
  assert.match(deps.python.version, /Python 3\.12/);
  assert.equal(deps.pillow.version, '10.2.0');
  assert.match(deps.ffmpeg.version, /ffmpeg version/);
  assert.ok(calls.some((c) => c[0] === 'py' && c[1] === '-3'
    && c.some((a) => a.includes('import PIL'))));
});

test('detect: missing python also reports Pillow, with install hints', () => {
  const deps = detectRenderDeps({
    platform: 'win32', runner: fakeRunner({ python: false }),
  });
  assert.equal(deps.ok, false);
  assert.deepEqual(deps.missing, ['python', 'Pillow']);
  const text = formatMissingDeps(deps, {
    sessionPath: 'artifacts/ai-task/r1/session.txt',
    rerender: rerenderCommand('r1'),
  });
  assert.match(text, /winget install Python/);
  assert.match(text, /pip install Pillow/);
  assert.match(text, /session log saved at: artifacts\/ai-task\/r1\/session\.txt/);
  assert.match(text, /npm run render:ai-task -- --run r1/);
  assert.match(text, /no new payment\/transaction/);
});

test('detect: missing Pillow hints the detected interpreter pip command', () => {
  const deps = detectRenderDeps({
    platform: 'linux', runner: fakeRunner({ pillow: false }),
  });
  assert.deepEqual(deps.missing, ['Pillow']);
  assert.match(deps.hints.join('\n'), /python3 -m pip install Pillow/);
});

test('detect: missing ffmpeg hints per platform', () => {
  for (const [platform, pattern] of [
    ['linux', /apt install ffmpeg/],
    ['darwin', /brew install ffmpeg/],
    ['win32', /winget install Gyan\.FFmpeg/],
  ]) {
    const deps = detectRenderDeps({ platform, runner: fakeRunner({ ffmpeg: false }) });
    assert.deepEqual(deps.missing, ['ffmpeg'], platform);
    assert.match(deps.hints.join('\n'), pattern, platform);
  }
});

// --- argument parsing / skip render ------------------------------------------

test('parseDemoArgs: --skip-render and SKIP_RENDER env, help, unknown option', () => {
  assert.equal(parseDemoArgs([]).skipRender, false);
  assert.equal(parseDemoArgs(['--skip-render']).skipRender, true);
  assert.equal(parseDemoArgs([], { SKIP_RENDER: '1' }).skipRender, true);
  assert.equal(parseDemoArgs([], { SKIP_RENDER: 'true' }).skipRender, true);
  assert.equal(parseDemoArgs([], { SKIP_RENDER: '0' }).skipRender, false);
  assert.equal(parseDemoArgs(['--help']).help, true);
  assert.throws(() => parseDemoArgs(['--bogus']), /unknown option/);
});

test('parseRenderArgs: --run, positional, dry-run, conflicts', () => {
  assert.equal(parseRenderArgs(['--run', 'r1']).runId, 'r1');
  assert.equal(parseRenderArgs(['--run=r1', '--dry-run']).dryRun, true);
  const pos = parseRenderArgs(['session.txt', 'out.mp4', 'My title']);
  assert.deepEqual(pos.positional, ['session.txt', 'out.mp4', 'My title']);
  assert.equal(pos.title, 'My title');
  assert.throws(() => parseRenderArgs([]), /expected --run/);
  assert.throws(() => parseRenderArgs(['--run', 'r1', 'a', 'b']), /not both/);
  assert.throws(() => parseRenderArgs(['--bogus']), /unknown option/);
});

// --- run artifacts -------------------------------------------------------------

test('runId/paths: deterministic shape, traversal rejected, gitignored root', () => {
  assert.equal(makeRunId(new Date('2026-12-25T17:18:04Z'), 'ab12cd'),
    '20261225T171804Z-ab12cd');
  const paths = runPaths('20261225T171804Z-ab12cd');
  assert.equal(paths.sessionPath,
    'artifacts/ai-task/20261225T171804Z-ab12cd/session.txt');
  assert.equal(paths.resultPath,
    'artifacts/ai-task/20261225T171804Z-ab12cd/result.json');
  assert.equal(isValidRunId('../escape'), false);
  assert.equal(isValidRunId('a/b'), false);
  assert.throws(() => runPaths('..'), /invalid runId/);
  assert.match(readFileSync(join(ROOT, '.gitignore'), 'utf8'), /^artifacts\/$/m);
});

test('buildResultRecord picks fields explicitly: no secrets can leak', () => {
  const record = buildResultRecord({
    runId: 'r1',
    recordedAt: '2026-12-25T00:00:00Z',
    orders: [{
      scenario: 'buy', orderId: 'ord-1', decision: 'approved',
      status: 'delivered', amountMinor: 5_000_000, hash: 'abc',
      AGENT_TOKEN: 'super-secret-value', apiResponse: { secret: 'nope' },
    }],
    dataset: {
      dataset: 'stellar-testnet recent transaction fees (Horizon)',
      available: true, generatedAt: '2026-12-25T00:00:00Z',
      source: { name: 'Stellar testnet Horizon', url: 'https://horizon-testnet.stellar.org/transactions?limit=20&order=desc' },
      count: 20, medianFeeStroops: 100,
    },
    video: { status: 'skipped', detail: 'rendering skipped' },
  });
  const json = JSON.stringify(record);
  assert.doesNotMatch(json, /super-secret-value|nope/);
  assert.equal(record.orders[0].hash, 'abc');
  assert.equal(record.dataset.medianFeeStroops, 100);
  assert.equal(record.video.status, 'skipped');
  assert.equal(record.rerenderCommand, 'npm run render:ai-task -- --run r1');
});

test('video status markdown: rendered names the run; others say not updated', () => {
  const rendered = videoStatusMarkdown({
    status: 'rendered', runId: 'r1', generatedAt: '2026-12-25T01:00:00Z',
  });
  assert.match(rendered, /rendered from run `r1` at 2026-12-25T01:00:00Z/);
  for (const status of ['skipped', 'missing-deps', 'render-failed']) {
    const text = videoStatusMarkdown({ status, runId: 'r1', detail: 'missing Pillow' });
    assert.match(text, /not updated for run `r1`/, status);
    assert.match(text, /previous run/, status);
    assert.match(text, /npm run render:ai-task -- --run r1/, status);
    assert.match(text, /artifacts\/ai-task\/r1\/session\.txt/, status);
  }
  const md = `before\n${videoStatusMarkdown({ status: 'skipped', runId: 'r1' })}\nafter`;
  const updated = replaceVideoStatus(md, rendered);
  assert.match(updated, /before\n<!-- video-status:start -->/);
  assert.match(updated, /rendered from run `r1`/);
  assert.match(updated, /\nafter$/);
  assert.equal(replaceVideoStatus('no markers', rendered), null);
});

// --- render step: never clobber the old video ----------------------------------

test('render: missing deps leaves existing video untouched, never renders', () => {
  const dir = tmp();
  const session = join(dir, 'session.txt');
  const out = join(dir, 'ai-task-demo.mp4');
  writeFileSync(session, 'log\n');
  writeFileSync(out, 'OLD-VIDEO');
  const calls = [];
  const result = renderSessionVideo({
    sessionPath: session, outPath: out, platform: 'linux',
    runner: fakeRunner({ pillow: false, calls }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'missing-deps');
  assert.equal(result.exitCode, 2);
  assert.equal(readFileSync(out, 'utf8'), 'OLD-VIDEO');
  assert.ok(!calls.some((c) => c.some((a) => a.includes('render-terminal-video'))));
});

test('render: renderer failure leaves existing video untouched, temp cleaned', () => {
  const dir = tmp();
  const session = join(dir, 'session.txt');
  const out = join(dir, 'ai-task-demo.mp4');
  writeFileSync(session, 'log\n');
  writeFileSync(out, 'OLD-VIDEO');
  const result = renderSessionVideo({
    sessionPath: session, outPath: out, platform: 'linux',
    runner: fakeRunner({ render: 'fail' }),
  });
  assert.equal(result.status, 'render-failed');
  assert.equal(result.exitCode, 1);
  assert.equal(readFileSync(out, 'utf8'), 'OLD-VIDEO');
  assert.equal(existsSync(`${out}.tmp-${process.pid}.mp4`), false);
});

test('render: success replaces video only via temp file; command shape', () => {
  const dir = tmp();
  const session = join(dir, 'session.txt');
  const out = join(dir, 'sub', 'ai-task-demo.mp4');
  writeFileSync(session, 'log\n');
  const calls = [];
  const result = renderSessionVideo({
    sessionPath: session, outPath: out, platform: 'linux',
    runner: fakeRunner({ calls }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'rendered');
  assert.equal(readFileSync(out, 'utf8'), 'NEW-VIDEO');
  const renderCall = calls.find((c) => c.some((a) => a.includes('render-terminal-video')));
  assert.equal(renderCall[0], 'python3');
  assert.equal(renderCall[2], session);
  assert.match(renderCall[3], /\.tmp-\d+\.mp4$/); // renders to temp, then renames
  assert.deepEqual(
    buildRenderCommand({
      python: { command: 'py', argsPrefix: ['-3'] },
      sessionPath: 's.txt', outPath: 'o.mp4', title: 'T',
    }),
    { command: 'py', args: ['-3', 'scripts/render-terminal-video.py', 's.txt', 'o.mp4', 'T'] },
  );
});

test('render: dry-run builds the command without rendering, even if deps missing', () => {
  const dir = tmp();
  const session = join(dir, 'session.txt');
  writeFileSync(session, 'log\n');
  const calls = [];
  const result = renderSessionVideo({
    sessionPath: session, outPath: join(dir, 'o.mp4'), platform: 'linux',
    runner: fakeRunner({ pillow: false, calls }), dryRun: true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'dry-run');
  assert.equal(result.command.command, 'python3');
  assert.match(result.detail, /missing dependencies: Pillow/);
  assert.ok(!calls.some((c) => c.some((a) => a.includes('render-terminal-video'))));
  assert.equal(existsSync(join(dir, 'o.mp4')), false);
});

test('render: missing session log is a clear error, not a render attempt', () => {
  const result = renderSessionVideo({
    sessionPath: join(tmp(), 'nope.txt'), outPath: join(tmp(), 'o.mp4'),
    runner: fakeRunner(),
  });
  assert.equal(result.status, 'missing-session');
  assert.equal(result.exitCode, 2);
});

// --- re-render CLI: log only, no payment ----------------------------------------

function seedRun(dir, runId, { mdRunId = runId } = {}) {
  const paths = runPaths(runId);
  mkdirSync(join(dir, paths.runDir), { recursive: true });
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, paths.sessionPath), '[00:00:00] saved session\n');
  writeFileSync(join(dir, paths.resultPath), JSON.stringify(
    buildResultRecord({ runId, recordedAt: '2026-12-25T00:00:00Z', video: { status: 'skipped' } }),
  ));
  writeFileSync(join(dir, 'docs/ai-task-demo.mp4'), 'OLD-VIDEO');
  writeFileSync(join(dir, 'docs/ai-task-demo.md'),
    `# demo\nrun \`${mdRunId}\`\n${videoStatusMarkdown({ status: 'skipped', runId: mdRunId })}\n`);
  return paths;
}

test('cli --run: renders from saved log, updates docs + result, no payment calls', () => {
  const dir = tmp();
  const paths = seedRun(dir, 'run-1');
  const calls = [];
  const out = [];
  const code = runRenderCli(['--run', 'run-1'], {
    cwd: dir, platform: 'linux', runner: fakeRunner({ calls }),
    log: (s) => out.push(s), error: (s) => out.push(s),
    now: () => new Date('2026-12-25T02:00:00Z'),
  });
  assert.equal(code, 0);
  assert.equal(readFileSync(join(dir, paths.videoPath), 'utf8'), 'NEW-VIDEO');
  assert.equal(readFileSync(join(dir, 'docs/ai-task-demo.mp4'), 'utf8'), 'NEW-VIDEO');
  const md = readFileSync(join(dir, 'docs/ai-task-demo.md'), 'utf8');
  assert.match(md, /rendered from run `run-1` at 2026-12-25T02:00:00\.000Z/);
  const record = JSON.parse(readFileSync(join(dir, paths.resultPath), 'utf8'));
  assert.equal(record.video.status, 'rendered');
  assert.match(out.join('\n'), /no payment or transaction was made/);
  // Only version probes and the renderer ran: nothing that could pay.
  for (const call of calls) {
    assert.match(call[0], /^(python3|ffmpeg)$/);
    assert.doesNotMatch(call.join(' '), /buy_api|merchant\.js|setup-testnet|ai-task-demo\.js/i);
  }
});

test('cli --run: missing deps keeps old docs video, exit 2, hints + rerender', () => {
  const dir = tmp();
  seedRun(dir, 'run-2');
  const errs = [];
  const code = runRenderCli(['--run', 'run-2'], {
    cwd: dir, platform: 'linux', runner: fakeRunner({ ffmpeg: false }),
    log: () => {}, error: (s) => errs.push(s),
  });
  assert.equal(code, 2);
  assert.equal(readFileSync(join(dir, 'docs/ai-task-demo.mp4'), 'utf8'), 'OLD-VIDEO');
  const text = errs.join('\n');
  assert.match(text, /missing: ffmpeg/);
  assert.match(text, /apt install ffmpeg/);
  assert.match(text, /artifacts\/ai-task\/run-2\/session\.txt/);
  assert.match(text, /npm run render:ai-task -- --run run-2/);
  assert.match(text, /NOT updated/);
});

test('cli --run: docs recording a different run are left untouched', () => {
  const dir = tmp();
  const paths = seedRun(dir, 'run-3', { mdRunId: 'someone-else' });
  const code = runRenderCli(['--run', 'run-3'], {
    cwd: dir, platform: 'linux', runner: fakeRunner(),
    log: () => {}, error: () => {},
  });
  assert.equal(code, 0);
  assert.equal(readFileSync(join(dir, paths.videoPath), 'utf8'), 'NEW-VIDEO');
  assert.equal(readFileSync(join(dir, 'docs/ai-task-demo.mp4'), 'utf8'), 'OLD-VIDEO');
});

test('cli: positional absolute session/output paths render as given', () => {
  const dir = tmp();
  const session = join(dir, 'session.txt');
  const out = join(dir, 'out.mp4');
  writeFileSync(session, 'log\n');
  const code = runRenderCli([session, out], {
    cwd: ROOT, platform: 'linux', runner: fakeRunner(),
    log: () => {}, error: () => {},
  });
  assert.equal(code, 0);
  assert.equal(readFileSync(out, 'utf8'), 'NEW-VIDEO');
});

test('cli: missing log and bad usage exit 2; --help exits 0', () => {
  const dir = tmp();
  const errs = [];
  assert.equal(runRenderCli(['--run', 'nope'], {
    cwd: dir, runner: fakeRunner(), log: () => {}, error: (s) => errs.push(s),
  }), 2);
  assert.match(errs.join('\n'), /session log not found/);
  assert.equal(runRenderCli(['--bogus'], {
    cwd: dir, runner: fakeRunner(), log: () => {}, error: () => {},
  }), 2);
  const out = [];
  assert.equal(runRenderCli(['--help'], {
    cwd: dir, runner: fakeRunner(), log: (s) => out.push(s), error: () => {},
  }), 0);
  assert.match(out.join('\n'), /no payment/);
});

// --- wiring guards ---------------------------------------------------------------

test('wiring: npm script, demo uses fee dataset + skip-render, no fixed sample', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['render:ai-task'], 'node scripts/render-session-video.js');
  assert.equal(pkg.scripts['demo:ai-task'], 'node scripts/ai-task-demo.js');
  const demo = readFileSync(join(ROOT, 'scripts/ai-task-demo.js'), 'utf8');
  assert.match(demo, /createFeeDataset\(\)|createFeeDataset\(\{/);
  assert.match(demo, /from '\.\.\/src\/fee-dataset\.js'/);
  assert.match(demo, /parseDemoArgs/);
  assert.match(demo, /medianFeeStroops/);
  assert.doesNotMatch(demo, /fixed sample|sample data|5s settlement|100-stroop/);
});
