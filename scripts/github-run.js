'use strict';

// GitHub Actions entrypoint. Credentials never go through CLI arguments.
const fs = require('node:fs');
const { run, withAuthRetry, listClasses } = require('../tick.js');

function parseLearnTime(value = '60') {
  const input = String(value).trim();
  const match = /^(\d+)(?:\s*[-~:]\s*(\d+))?$/.exec(input);
  if (!match) throw new Error('Learn time must be seconds (e.g. 60 or 60-180).');
  const min = Number(match[1]);
  const max = match[2] === undefined ? min : Number(match[2]);
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) ||
      min < 0 || max > 86400 || min > max) {
    throw new Error('Learn time must be 0..86400 seconds, with min <= max.');
  }
  return min === max ? String(min) : `${min}-${max}`;
}

function parseConcurrency(value = '3') {
  const input = String(value).trim();
  if (!/^\d+$/.test(input)) throw new Error('Concurrency must be a whole number.');
  const number = Number(input);
  if (!Number.isSafeInteger(number) || number < 1 || number > 16) {
    throw new Error('Concurrency must be between 1 and 16.');
  }
  return number;
}

function optionsFromEnv(env = process.env) {
  // Username and password are the same MSV for this university login.
  // MSV comes from workflow_dispatch and may be visible in run metadata. Never log it.
  const msv = String(env.LMS_MSV || '').trim();
  if (!msv) throw new Error('Missing MSV workflow input.');
  const mode = String(env.LMS_MODE || 'run');
  if (!['run', 'scan', 'classes'].includes(mode)) throw new Error('Unsupported LMS mode.');
  const classSelector = String(env.LMS_CLASS || 'all').trim() || 'all';
  if (classSelector.length > 512) throw new Error('Class selector is too long.');
  const dryRunRaw = String(env.LMS_DRY_RUN || 'false').toLowerCase();
  if (dryRunRaw !== 'true' && dryRunRaw !== 'false') {
    throw new Error('Dry-run must be true or false.');
  }
  return {
    username: msv,
    password: msv,
    mode,
    class: classSelector,
    time: parseLearnTime(env.LMS_LEARN_TIME || '60'),
    concurrency: parseConcurrency(env.LMS_REQUEST_CONCURRENCY || '3'),
    dryRun: dryRunRaw === 'true',
    verbose: false,
  };
}

function writeSummary(report, dryRun) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  const classes = Array.isArray(report.classes) ? report.classes : [];
  const failedClasses = classes.filter(c => (c.errors || []).length > 0).length;
  const lines = [
    '## VNU LMS action result',
    '',
    `- Mode: **${dryRun ? 'dry-run (no writes)' : 'run'}**`,
    `- Classes processed: **${classes.length}**`,
    `- Items marked: **${report.ok || 0}**`,
    `- Failed items: **${report.fail || 0}**`,
    `- Skipped (dry-run): **${report.skipped || 0}**`,
    `- Classes with errors: **${failedClasses}**`,
    `- Unknown class selectors: **${(report.unknown || []).length}**`,
    '',
    'Check the job logs for details; successful requests are not a substitute for real course participation.',
    '',
  ];
  fs.appendFileSync(summaryPath, lines.join('\n'), 'utf8');
}

async function main() {
  const opts = optionsFromEnv();
  console.log(`Starting LMS ${opts.mode}${opts.dryRun ? ' (dry-run)' : ''}: class=${opts.class}, time=${opts.time}s, concurrency=${opts.concurrency}`);
  if (opts.mode === 'classes') {
    const classes = await withAuthRetry(opts, (ctx) => listClasses(ctx));
    for (const c of classes) console.log(`${c.title} | ${c.code || ''} | ${c.id}`);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY, `## LMS classes\n\nFound ${classes.length} classes. See job logs for names and IDs.\n`);
    if (!classes.length) process.exitCode = 1;
    return;
  }
  if (opts.mode === 'scan') opts.dryRun = true;
  const report = await run(opts);
  writeSummary(report, opts.dryRun);
  console.log(`Finished: classes=${report.classes.length}, marked=${report.ok}, failed=${report.fail}, api_calls=${report.calls}`);
  // Match local CLI semantics: warnings about remaining items are not failed requests.
  const hasErrors = !report.classes.length ||
    Number(report.fail || 0) > 0 ||
    (report.unknown || []).length > 0 ||
    report.classes.some(c => (c.total === 0 && (c.errors || []).length > 0));
  if (hasErrors) process.exitCode = 1;
}

if (require.main === module) {
  main().catch(err => {
    console.error('LMS action failed:', err && err.message ? err.message : String(err));
    process.exitCode = 1;
  });
}

module.exports = { parseLearnTime, parseConcurrency, optionsFromEnv, writeSummary };
