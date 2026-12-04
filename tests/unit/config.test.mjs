import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import { describe, it } from 'node:test';
import { ALL_FEEDS, Config, ConfigError, DEFAULTS, filterFeeds, resolveConfig } from '../../lib/index.mjs';

const stateFile = new URL('file:///tmp/wechat-test.json');

describe('config', () => {
  it('is read-only and credential-free by default', () => {
    assert.ok(Object.isFrozen(DEFAULTS));
    assert.ok(Object.isFrozen(ALL_FEEDS));
    assert.ok(ALL_FEEDS.every(Object.isFrozen));
    const cfg = resolveConfig(Config({}), { SUB2API_API_KEY: 'ignore-me', LLM_BASE_URL: 'ignore-me' });
    assert.deepEqual(cfg.feeds, ALL_FEEDS);
    assert.equal(cfg.rssBase, DEFAULTS.rssBase);
    assert.equal(cfg.sendEnabled, false);
    assert.equal(cfg.llmMode, 'none');
    assert.ok(isAbsolute(cfg.stateFile));
    for (const field of ['onebotUrl', 'groupId', 'llmBase', 'llmModel', 'llmKey', 'onebotToken']) assert.equal(cfg[field], undefined);
  });

  it('filters feed names without double-counting a match', () => {
    for (const filter of ['', null, undefined, ', ,']) {
      const result = filterFeeds(filter);
      assert.deepEqual(result, ALL_FEEDS);
      assert.notEqual(result, ALL_FEEDS);
    }
    assert.deepEqual(filterFeeds('不存在,量子'), [ALL_FEEDS[2]]);
    assert.deepEqual(filterFeeds('机器,机器'), [ALL_FEEDS[0]]);
    assert.deepEqual(filterFeeds('nothing'), []);
  });

  it('resolves explicit overrides, then deployment environment, then defaults', () => {
    const env = {
      WECHAT_FEEDS: '新智元', WECHAT_RSS_BASE: 'https://env.example/rss', WECHAT_SEND_ENABLED: '1',
      WECHAT_GROUP_ID: '123456', WECHAT_ONEBOT_URL: 'http://127.0.0.1:3000', WECHAT_ONEBOT_TOKEN: 'local-token',
      WECHAT_LLM_MODE: 'http', WECHAT_LLM_BASE_URL: 'https://env.example/v1/', WECHAT_LLM_MODEL: 'env-model',
      WECHAT_LLM_API_KEY: 'env-key', WECHAT_NODE_NAME: 'env-node', WECHAT_NODE_CHAR_LIMIT: '900', WECHAT_PICK: '3',
    };
    const fromEnv = resolveConfig({}, env);
    assert.equal(fromEnv.groupId, 123456);
    assert.equal(fromEnv.sendEnabled, true);
    assert.equal(fromEnv.onebotToken, 'local-token');
    assert.equal(fromEnv.nodeCharLimit, 900);
    assert.equal(fromEnv.pickCount, 3);
    assert.equal(fromEnv.llmKey, 'env-key');
    assert.equal(fromEnv.llmBase, 'https://env.example/v1');
    assert.deepEqual(fromEnv.feeds, [ALL_FEEDS[1]]);
    const options = {
      feeds: [{ name: ' 源 ', id: 'feed-id' }], rssBase: 'https://option.example/rss/', stateFile: stateFile.pathname,
      sendEnabled: false, groupId: '54321', pickCount: '7', candidateCap: '12', nodeName: 'opt',
      httpTimeoutMs: '2500', llmTimeoutMs: '3000', textSliceLen: '4000', promptSliceLen: '1000',
      llmMode: 'host', llmProvider: 'configured-provider', llmModel: 'configured-model',
    };
    const chosen = resolveConfig(options, env);
    assert.deepEqual(chosen.feeds, [{ name: '源', id: 'feed-id' }]);
    assert.equal(chosen.rssBase, 'https://option.example/rss');
    assert.equal(chosen.groupId, 54321);
    assert.equal(chosen.nodeName, 'opt');
    assert.equal(chosen.sendEnabled, false);
    assert.equal(chosen.onebotToken, undefined);
    assert.equal(chosen.llmProvider, 'configured-provider');
    assert.equal(chosen.llmModel, 'configured-model');
    assert.equal(chosen.llmKey, undefined);
    assert.equal(chosen.llmBase, undefined);
    for (const key of ['pickCount', 'candidateCap', 'httpTimeoutMs', 'llmTimeoutMs', 'textSliceLen', 'promptSliceLen']) assert.equal(chosen[key], Number(options[key]));
    assert.deepEqual(resolveConfig({ feedsFilter: '量子' }, env).feeds, [ALL_FEEDS[2]]);
  });

  it('exposes typed DSH settings and no credential fields', () => {
    const adjusted = Config({ llmMode: 'host', llmProvider: 'fixture', pickCount: 2, sendEnabled: false });
    assert.equal(adjusted.pickCount, 2);
    assert.equal(adjusted.llmMode, 'host');
    assert.ok(!('llmKey' in Config.dict));
    assert.ok(!('onebotToken' in Config.dict));
    for (const bad of [{ pickCount: '2' }, { pickCount: 0 }, { sendEnabled: 'true' }, { llmMode: 'auto' }, { feeds: [{ name: 'A', id: 'x/y' }] }]) {
      assert.throws(() => Config(bad));
    }
  });

  it('rejects missing or unsafe fields without echoing values', () => {
    const repeated = [{ name: 'A', id: 'abc' }, { name: 'A', id: 'def' }];
    const invalid = [
      { feeds: [] }, { feeds: [null] }, { feeds: [{ name: 1, id: 'x' }] }, { feeds: [{ name: 'A', id: '' }] },
      { feeds: repeated }, { feeds: new Array(13).fill(repeated[0]) }, { feedsFilter: 'missing' },
      { groupId: '' }, { groupId: 0 }, { groupId: 1.5 }, { pickCount: 'invalid' }, { pickCount: 2.5 },
      { candidateCap: -1 }, { pickCount: 3, candidateCap: 2 }, { nodeCharLimit: 99 },
      { httpTimeoutMs: 0 }, { llmTimeoutMs: -1 }, { stateFile: '' }, { stateFile: 123 }, { stateFile: 'relative.json' },
      { rssBase: 'file:///tmp/feed' }, { rssBase: 'http://example.org' }, { rssBase: 'https://hello:secret@example.org' },
      { rssBase: 'https://example.org/#frag' }, { onebotUrl: 'not-a-url' }, { sendEnabled: true, groupId: 1 },
      { sendEnabled: 'please' }, { sendEnabled: true, groupId: 1, onebotUrl: 'https://example.org', onebotToken: 'secret\r\n' },
      { llmMode: 'host', llmModel: 'model' }, { llmMode: 'http', llmModel: 'model', llmBase: 'ftp://example.org' },
      { llmMode: 'http', llmModel: 'model', llmBase: 'https://example.org/?key=secret' }, { llmMode: 'please' },
    ];
    for (const options of invalid) assert.throws(() => resolveConfig(options, {}), (error) => error instanceof ConfigError && !error.message.includes('secret'), JSON.stringify(options));
  });
});
