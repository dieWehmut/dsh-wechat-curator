import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ALL_FEEDS, ConfigError, DEFAULTS, filterFeeds, resolveConfig } from '../../lib/index.mjs';

describe('config', () => {
  it('exports immutable defaults and feed definitions', () => {
    assert.ok(Object.isFrozen(DEFAULTS));
    assert.ok(Object.isFrozen(ALL_FEEDS));
    assert.ok(ALL_FEEDS.every((feed) => Object.isFrozen(feed)));
    assert.equal(ALL_FEEDS.length, 3);
  });

  it('filterFeeds returns all feeds for empty filters', () => {
    for (const filter of ['', null, undefined, ', ,']) {
      const result = filterFeeds(filter);
      assert.deepEqual(result, ALL_FEEDS);
      assert.notEqual(result, ALL_FEEDS);
    }
  });

  it('filterFeeds supports comma-separated substring matches', () => {
    assert.deepEqual(filterFeeds('机器').map((feed) => feed.name), ['机器之心']);
    assert.deepEqual(filterFeeds('不存在,量子').map((feed) => feed.name), ['量子位']);
    assert.deepEqual(filterFeeds('机器,机器'), [ALL_FEEDS[0]]);
    assert.deepEqual(filterFeeds('nothing'), []);
  });

  it('resolveConfig applies defaults without reading ambient environment variables', () => {
    const config = resolveConfig({}, {});
    assert.equal(config.rssBase, DEFAULTS.rssBase);
    assert.equal(config.groupId, DEFAULTS.groupId);
    assert.equal(config.llmModel, DEFAULTS.llmModel);
    assert.equal(config.llmKey, '');
    assert.deepEqual(config.feeds, ALL_FEEDS);
  });

  it('environment values override defaults and explicit options take precedence', () => {
    const env = {
      WECHAT_FEEDS: '新智元',
      WECHAT_RSS_BASE: 'https://env.example/rss',
      WECHAT_GROUP_ID: '123456',
      ONEBOT_URL: 'http://env.example:3000',
      WECHAT_NODE_NAME: 'env-node',
      WECHAT_NODE_CHAR_LIMIT: '900',
      LLM_BASE_URL: 'http://env.example/v1',
      LLM_MODEL: 'env-model',
      SUB2API_API_KEY: 'env-key',
      WECHAT_PICK: '3',
      WECHAT_STATE: '/tmp/env-state.json',
    };
    const fromEnv = resolveConfig({}, env);
    assert.equal(fromEnv.groupId, 123456);
    assert.equal(fromEnv.nodeCharLimit, 900);
    assert.equal(fromEnv.pickCount, 3);
    assert.equal(fromEnv.llmKey, 'env-key');
    assert.deepEqual(fromEnv.feeds, [ALL_FEEDS[1]]);

    const feeds = [{ name: 'custom', id: 'feed-id' }];
    const config = resolveConfig({
      feeds,
      rssBase: 'https://option.example/rss',
      groupId: '654321',
      onebotUrl: 'https://option.example/onebot',
      nodeName: 'option-node',
      nodeCharLimit: '1200',
      llmBase: 'https://option.example/v1',
      llmModel: 'option-model',
      llmKey: 'option-key',
      pickCount: '7',
      candidateCap: '12',
      httpTimeoutMs: '2500',
      llmTimeoutMs: '3000',
      stateFile: '/tmp/option-state.json',
      textSliceLen: '4000',
      promptSliceLen: '1000',
    }, env);
    assert.equal(config.feeds, feeds);
    assert.equal(config.rssBase, 'https://option.example/rss');
    assert.equal(config.groupId, 654321);
    assert.equal(config.onebotUrl, 'https://option.example/onebot');
    assert.equal(config.nodeName, 'option-node');
    assert.equal(config.nodeCharLimit, 1200);
    assert.equal(config.llmBase, 'https://option.example/v1');
    assert.equal(config.llmModel, 'option-model');
    assert.equal(config.llmKey, 'option-key');
    assert.equal(config.pickCount, 7);
    assert.equal(config.candidateCap, 12);
    assert.equal(config.httpTimeoutMs, 2500);
    assert.equal(config.llmTimeoutMs, 3000);
    assert.equal(config.stateFile, '/tmp/option-state.json');
    assert.equal(config.textSliceLen, 4000);
    assert.equal(config.promptSliceLen, 1000);
  });

  it('feedsFilter option overrides environment and empty numeric values fall back', () => {
    const config = resolveConfig({ feedsFilter: '量子', groupId: '', pickCount: 'invalid' }, {
      WECHAT_FEEDS: '机器', WECHAT_PICK: '3',
    });
    assert.deepEqual(config.feeds, [ALL_FEEDS[2]]);
    assert.equal(config.groupId, DEFAULTS.groupId);
    assert.equal(config.pickCount, DEFAULTS.pickCount);
  });

  it('rejects invalid feeds, IDs, URLs, limits and state paths', () => {
    const invalid = [
      { feeds: [] },
      { feeds: [null] },
      { feeds: [{ name: 1, id: 'ok' }] },
      { feeds: [{ name: 'ok', id: '' }] },
      { groupId: 0 },
      { groupId: 1.5 },
      { pickCount: 0 },
      { pickCount: 2.5 },
      { candidateCap: -1 },
      { rssBase: 'file:///tmp/feed' },
      { onebotUrl: 'not-a-url' },
      { llmBase: 'ftp://example.com' },
      { nodeCharLimit: 99 },
      { httpTimeoutMs: 0 },
      { llmTimeoutMs: -1 },
      { stateFile: '' },
      { stateFile: 123 },
    ];
    for (const options of invalid) {
      assert.throws(() => resolveConfig(options, {}), ConfigError, JSON.stringify(options));
    }
  });
});
