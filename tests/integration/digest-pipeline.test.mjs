import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { run } from '../../lib/index.mjs';

const DATE = '2026-12-05';

function rss(items) {
  return `<?xml version="1.0"?><rss><channel>${items.map((item) => `
    <item><title>${item.title}</title><link>${item.link}</link>
    <pubDate>Fri, 05 Dec 2026 08:00:00 GMT</pubDate>
    <description>${item.text}</description></item>`).join('')}</channel></rss>`;
}

async function localServer(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

async function jsonBody(request) {
  let text = '';
  for await (const chunk of request) text += chunk;
  return JSON.parse(text);
}

function reply(response, status, payload) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(payload));
}

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'wechat-integration-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const localWarnings = [];
  return {
    stateFile: join(directory, 'state.json'),
    warnings: localWarnings,
    logger: (level, message) => {
      if (level === 'warn') localWarnings.push(message);
    },
  };
}

const ARTICLES = [
  { title: '推理模型实测', link: 'https://articles.test/inference', text: '推理时延下降百分之三十，附完整评测方法。' },
  { title: '智能体工程实践', link: 'https://articles.test/agents', text: '介绍任务规划、失败重试与线上监控数据。' },
];

test('RSS -> LLM -> QQ converges with API fallback and durable deduplication', async (t) => {
  const local = fixture(t);
  const llmRequests = [];
  const qqRequests = [];
  const rssBase = await localServer(t, (request, response) => {
    if (request.url === '/ai.xml') {
      response.writeHead(200, { 'content-type': 'application/rss+xml' });
      response.end(rss(ARTICLES));
    } else {
      response.writeHead(404).end();
    }
  });
  const llmBase = await localServer(t, async (request, response) => {
    const body = await jsonBody(request);
    llmRequests.push({ url: request.url, authorization: request.headers.authorization, body });
    reply(response, 200, { choices: [{ message: { content: JSON.stringify({ picks: [
      { index: 1, reason: '工程细节完整', summary: '智能体链路的重试与监控实践。' },
      { index: 0, reason: '实测数据充分', summary: '推理优化的实验设置与量化结果。' },
    ] }) } }] });
  });
  const onebotUrl = await localServer(t, async (request, response) => {
    const body = await jsonBody(request);
    qqRequests.push({ url: request.url, authorization: request.headers.authorization, body });
    if (request.url === '/get_login_info') {
      reply(response, 200, { status: 'ok', retcode: 0, data: { user_id: 424242 } });
    } else if (request.url === '/send_group_forward_msg') {
      reply(response, 200, { status: 'failed', retcode: 1404, message: 'alias required' });
    } else if (request.url === '/send_forward_msg') {
      reply(response, 200, { status: 'ok', retcode: 0, data: { message_id: 7 } });
    } else {
      reply(response, 404, { status: 'failed' });
    }
  });
  const options = {
    date: DATE,
    send: true,
    env: {},
    logger: local.logger,
    config: {
      rssBase,
      feeds: [{ name: 'AI 观察', id: 'ai' }],
      llmMode: 'http',
      llmModel: 'integration-model',
      llmBase,
      llmKey: 'local-secret',
      sendEnabled: true,
      onebotUrl,
      onebotToken: 'onebot-secret',
      groupId: 123456,
      stateFile: local.stateFile,
      pickCount: 2,
    },
  };

  const result = await run(options);
  assert.equal(result.code, 0);
  assert.equal(result.fetched, 2);
  assert.equal(result.pushed, true);
  assert.equal(result.llmFailed, false);
  assert.deepEqual(result.items.map((item) => item.link), [ARTICLES[1].link, ARTICLES[0].link]);
  assert.equal(llmRequests.length, 1);
  assert.equal(llmRequests[0].url, '/chat/completions');
  assert.equal(llmRequests[0].authorization, 'Bearer local-secret');
  assert.equal(llmRequests[0].body.model, 'integration-model');
  assert.match(llmRequests[0].body.messages[1].content, /失败重试与线上监控数据/);
  assert.deepEqual(qqRequests.map((request) => request.url), [
    '/get_login_info', '/send_group_forward_msg', '/send_forward_msg',
  ]);
  assert.equal(qqRequests[2].body.group_id, 123456);
  const nodes = qqRequests[2].body.messages;
  assert.equal(nodes.length, 3);
  assert.equal(nodes[0].data.uin, '424242');
  assert.match(nodes[1].data.content[0].data.text, /智能体工程实践/);
  assert.match(nodes[1].data.content[0].data.text, /重试与监控实践/);
  assert.match(nodes[2].data.content[0].data.text, /推理模型实测/);
  const state = JSON.parse(readFileSync(local.stateFile, 'utf8'));
  assert.equal(state.date, DATE);
  assert.deepEqual(state.sent, [ARTICLES[1].link, ARTICLES[0].link]);
  assert.ok(state.lastSentAt);

  const repeated = await run(options);
  assert.equal(repeated.code, 0);
  assert.equal(repeated.fresh, 0);
  assert.equal(repeated.pushed, false);
  assert.equal(llmRequests.length, 1, 'deduplication happens before another LLM call');
  assert.equal(qqRequests.length, 3, 'deduplicated items are not sent to QQ again');
});

test('a partial RSS outage and an LLM outage still deliver a marked fallback', async (t) => {
  const local = fixture(t);
  let qqPublishes = 0;
  const rssBase = await localServer(t, (request, response) => {
    if (request.url === '/healthy.xml') {
      response.writeHead(200, { 'content-type': 'application/rss+xml' });
      response.end(rss(ARTICLES));
    } else {
      response.writeHead(503).end('temporarily unavailable');
    }
  });
  const llmBase = await localServer(t, async (request, response) => {
    await jsonBody(request);
    reply(response, 503, { error: 'model temporarily unavailable' });
  });
  const onebotUrl = await localServer(t, async (request, response) => {
    await jsonBody(request);
    if (request.url === '/send_group_forward_msg') qqPublishes += 1;
    reply(response, 200, { status: 'ok', retcode: 0, data: { user_id: 10001 } });
  });
  const result = await run({
    date: DATE,
    send: true,
    env: {},
    logger: local.logger,
    config: {
      rssBase,
      feeds: [{ name: '正常源', id: 'healthy' }, { name: '故障源', id: 'broken' }],
      llmMode: 'http',
      llmModel: 'integration-model',
      llmBase,
      sendEnabled: true,
      onebotUrl,
      groupId: 123456,
      stateFile: local.stateFile,
      pickCount: 2,
    },
  });
  assert.equal(result.code, 3);
  assert.equal(result.llmFailed, true);
  assert.equal(result.fetched, 2);
  assert.equal(result.pushed, true);
  assert.equal(qqPublishes, 1);
  assert.deepEqual(result.items.map((item) => item.title), ARTICLES.map((item) => item.title));
  assert.equal(result.mode, 'extractive');
  assert.ok(result.items.every((item) => item.summary.startsWith('正文节选：') && item.reason.startsWith('规则推荐：')));
  assert.deepEqual(result.sources.map(({ source, status, picked }) => [source, status, picked]), [['正常源', 'ok', 2], ['故障源', 'failed', 0]]);
  assert.ok(local.warnings.some((message) => message.includes('RSS HTTP 503')));
  assert.ok(local.warnings.some((message) => message.includes('模型调用失败')));
  assert.deepEqual(JSON.parse(readFileSync(local.stateFile, 'utf8')).sent, ARTICLES.map((item) => item.link));
});

test('QQ failure does not commit sent state; a later retry succeeds', async (t) => {
  const local = fixture(t);
  let llmCalls = 0;
  let publishCalls = 0;
  let qqAvailable = false;
  const rssBase = await localServer(t, (request, response) => {
    response.writeHead(200, { 'content-type': 'application/rss+xml' });
    response.end(rss(ARTICLES));
  });
  const llmBase = await localServer(t, async (request, response) => {
    await jsonBody(request);
    llmCalls += 1;
    reply(response, 200, { choices: [{ message: { content: '{"picks":[{"index":0,"reason":"有数据","summary":"实测摘要"}]}' } }] });
  });
  const onebotUrl = await localServer(t, async (request, response) => {
    await jsonBody(request);
    if (request.url === '/get_login_info') {
      reply(response, 200, { status: 'ok', retcode: 0, data: { user_id: 10001 } });
      return;
    }
    publishCalls += 1;
    reply(response, 200, qqAvailable
      ? { status: 'ok', retcode: 0, data: { message_id: 9 } }
      : { status: 'failed', retcode: 1, message: 'QQ unavailable' });
  });
  const options = {
    date: DATE,
    send: true,
    env: {},
    logger: local.logger,
    config: {
      rssBase,
      feeds: [{ name: 'AI 观察', id: 'ai' }],
      llmMode: 'http',
      llmModel: 'integration-model',
      llmBase,
      sendEnabled: true,
      onebotUrl,
      groupId: 123456,
      stateFile: local.stateFile,
      pickCount: 1,
    },
  };

  const failed = await run(options);
  assert.equal(failed.code, 1);
  assert.equal(failed.pushed, false);
  assert.equal(publishCalls, 1, 'unknown delivery failure must not trigger alias retry');
  assert.equal(existsSync(local.stateFile), false, 'failed delivery must not mark articles as sent');

  qqAvailable = true;
  const recovered = await run(options);
  assert.equal(recovered.code, 0);
  assert.equal(recovered.pushed, true);
  assert.equal(publishCalls, 2);
  assert.equal(llmCalls, 2, 'retry selects again because no success was committed');
  assert.deepEqual(JSON.parse(readFileSync(local.stateFile, 'utf8')).sent, [ARTICLES[0].link]);
});
