import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import {
  StateError, emptyState, filterFresh, markSent, readState, rollover, todayKey, writeState,
} from '../../lib/index.mjs';

const temporaryDirectories = [];
afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});
function statePath() {
  const directory = mkdtempSync(join(tmpdir(), 'wechat-digest-state-'));
  temporaryDirectories.push(directory);
  return join(directory, 'nested', 'state.json');
}

describe('state', () => {
  it('todayKey uses local calendar date with zero padding', () => {
    assert.equal(todayKey(new Date(2026, 0, 2, 23, 59)), '2026-01-02');
    assert.equal(todayKey(new Date(2026, 10, 11)), '2026-11-11');
    assert.match(todayKey(), /^\d{4}-\d{2}-\d{2}$/);
  });

  it('emptyState creates independent state and honors an explicit day', () => {
    assert.deepEqual(emptyState('2026-01-01'), { date: '2026-01-01', sent: [], lastSentAt: null });
    const first = emptyState();
    const second = emptyState();
    first.sent.push('a');
    assert.deepEqual(second.sent, []);
  });

  it('readState returns empty state for missing files', () => {
    assert.deepEqual(readState(statePath()), emptyState());
  });

  it('readState filters malformed fields but preserves valid strings', () => {
    const file = statePath();
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify({ date: 1, sent: ['a', 1, null, 'b'], lastSentAt: false }));
    assert.deepEqual(readState(file), { date: '', sent: ['a', 'b'], lastSentAt: null });
    assert.throws(() => readState(file, { strict: true }), StateError);
  });

  it('readState recovers from malformed JSON unless strict mode is enabled', () => {
    const file = statePath();
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, '{not-json');
    assert.deepEqual(readState(file), emptyState());
    assert.throws(() => readState(file, { strict: true }), (error) => {
      assert.ok(error instanceof StateError);
      assert.equal(error.code, 'STATE_ERROR');
      assert.match(error.message, /读取状态失败/);
      assert.ok(error.cause instanceof SyntaxError);
      return true;
    });
  });

  it('writeState creates directories, writes JSON and replaces existing state atomically', () => {
    const file = statePath();
    const state = { date: '2026-02-03', sent: ['https://a'], lastSentAt: '2026-02-03T01:00:00.000Z' };
    writeState(file, state);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), state);
    writeState(file, { ...state, sent: ['https://b'] });
    assert.deepEqual(readState(file), { ...state, sent: ['https://b'] });
  });

  it('writeState wraps filesystem failures', () => {
    const directory = mkdtempSync(join(tmpdir(), 'wechat-digest-state-'));
    temporaryDirectories.push(directory);
    assert.throws(() => writeState(directory, emptyState()), (error) => {
      assert.ok(error instanceof StateError);
      assert.match(error.message, /写入状态失败/);
      assert.ok(error.cause);
      return true;
    });
  });

  it('rollover clones state on the same day and resets links on a new day', () => {
    const state = { date: '2026-02-03', sent: ['a'], lastSentAt: 'timestamp' };
    const same = rollover(state, state.date);
    assert.deepEqual(same, state);
    assert.notEqual(same, state);
    assert.notEqual(same.sent, state.sent);
    assert.deepEqual(rollover(state, '2026-02-04'), {
      date: '2026-02-04', sent: [], lastSentAt: 'timestamp',
    });
    assert.deepEqual(rollover({ ...state, lastSentAt: undefined }, 'next'), {
      date: 'next', sent: [], lastSentAt: null,
    });
  });

  it('filterFresh removes malformed, duplicate and previously sent links', () => {
    const items = [
      { link: 'a' }, { link: 'b' }, { link: 'a' }, { link: '' },
      { link: 1 }, null, { link: 'c' },
    ];
    assert.deepEqual(filterFresh(items, { sent: ['a'] }), [{ link: 'b' }, { link: 'c' }]);
    assert.deepEqual(filterFresh(items, { sent: ['a'] }, { force: true }), [
      { link: 'a' }, { link: 'b' }, { link: 'c' },
    ]);
    assert.equal(items.length, 7);
  });

  it('markSent deduplicates links, ignores invalid entries and does not mutate input', () => {
    const original = { date: 'day', sent: ['a', 'b'], lastSentAt: null };
    const result = markSent(original, [
      { link: 'b' }, { link: 'c' }, { link: 'c' }, { link: '' }, { link: 2 }, {},
    ], { now: new Date('2026-02-03T01:02:03.000Z') });
    assert.deepEqual(result, {
      date: 'day', sent: ['a', 'b', 'c'], lastSentAt: '2026-02-03T01:02:03.000Z',
    });
    assert.deepEqual(original.sent, ['a', 'b']);
    assert.equal(original.lastSentAt, null);
    assert.equal(new Date(markSent(original, []).lastSentAt).getTime() <= Date.now(), true);
  });
});
