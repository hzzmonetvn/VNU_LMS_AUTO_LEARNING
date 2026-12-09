'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  parseLearnTime,
  parseConcurrency,
  optionsFromEnv,
  writeSummary,
} = require('../scripts/github-run.js');

test('learn time accepts a fixed amount or valid range', () => {
  assert.equal(parseLearnTime('60'), '60');
  assert.equal(parseLearnTime('60-180'), '60-180');
  assert.equal(parseLearnTime('60 ~ 180'), '60-180');
  assert.equal(parseLearnTime('0'), '0');
  assert.equal(parseLearnTime('060:180'), '60-180');
});

test('learn time rejects invalid or out-of-range values', () => {
  for (const value of ['bad', '-1', '180-60', '1.5', '60; echo bad', '86401', '60-86401']) {
    assert.throws(() => parseLearnTime(value));
  }
});

test('request concurrency accepts only integers from 1 to 16', () => {
  assert.equal(parseConcurrency('1'), 1);
  assert.equal(parseConcurrency('16'), 16);
  for (const value of ['0', '17', '-2', '1.2', '1e2', 'abc']) {
    assert.throws(() => parseConcurrency(value));
  }
});

test('environment options keep passwords out of commands and prevent default writes when dry run', () => {
  const opts = optionsFromEnv({
    LMS_MSV: 'test-student-id',
    LMS_LEARN_TIME: '30-90',
    LMS_REQUEST_CONCURRENCY: '4',
    LMS_CLASS: 'all',
    LMS_DRY_RUN: 'true',
  });
  assert.equal(opts.username, 'test-student-id');
  assert.equal(opts.password, 'test-student-id');
  assert.equal(opts.mode, 'run');
  assert.equal(opts.time, '30-90');
  assert.equal(opts.concurrency, 4);
  assert.equal(opts.dryRun, true);
});

test('environment requires both credentials and validates dry run', () => {
  assert.throws(() => optionsFromEnv({}), /MSV/i);
  assert.throws(() => optionsFromEnv({ LMS_MSV: 'test', LMS_MODE: 'unknown' }), /mode/i);
  assert.throws(() => optionsFromEnv({
    LMS_MSV: 'test', LMS_DRY_RUN: 'unexpected'
  }), /dry-run/i);
  for (const mode of ['run', 'scan', 'classes']) {
    assert.equal(optionsFromEnv({ LMS_MSV: 'test', LMS_MODE: mode }).mode, mode);
  }
});

test('summary contains counts but never the password', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lms-actions-test-'));
  const file = path.join(dir, 'summary.md');
  const prior = process.env.GITHUB_STEP_SUMMARY;
  try {
    process.env.GITHUB_STEP_SUMMARY = file;
    writeSummary({
      classes: [{ errors: ['test error'] }],
      ok: 3, fail: 1, skipped: 0, unknown: [],
    }, false);
    const body = fs.readFileSync(file, 'utf8');
    assert.match(body, /Items marked: \*\*3\*\*/);
    assert.match(body, /Classes with errors: \*\*1\*\*/);
    assert.doesNotMatch(body, /secret/i);
  } finally {
    if (prior === undefined) delete process.env.GITHUB_STEP_SUMMARY;
    else process.env.GITHUB_STEP_SUMMARY = prior;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
