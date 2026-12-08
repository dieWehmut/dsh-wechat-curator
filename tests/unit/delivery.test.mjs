import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publish, renderItem } from '../../lib/publisher.mjs';
import { publishPdf } from '../../lib/pdf-delivery.mjs';
import { resolveConfig } from '../../lib/config.mjs';
import { PublishError } from '../../lib/errors.mjs';
import { run } from '../../lib/index.mjs';

const SHARED_MODULE = new URL('../fixtures/digest-delivery.mjs', import.meta.url).href;
const REAL_SHARED_MODULE = process.env.WECHAT_TEST_DELIVERY_MODULE || '';
const ARTICLE = { source: '机器之心', title: '标题', link: 'https://example.org/a', pubDate: '2026-12-05', reason: '推荐', summary: '摘要' };
const BASE = { sendEnabled: true, groupId: 123, nodeName: '公众号精选', nodeCharLimit: 1800, httpTimeoutMs: 3000, delivery: { mode: 'text' } };
function config(extra = {}) { return { ...BASE, ...extra }; }
async function listen(handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}
async function receive(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function ok(res, data) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ status: 'ok', retcode: 0, data })); }

test('config defaults to original text and delivery options override WECHAT_DELIVERY_MODE', () => {
  assert.equal(resolveConfig({}, {}).delivery.mode, 'text');
  assert.equal(resolveConfig({}, { WECHAT_DELIVERY_MODE: 'pdf' }).delivery.mode, 'pdf');
  assert.equal(resolveConfig({ delivery: { mode: 'text' } }, { WECHAT_DELIVERY_MODE: 'pdf' }).delivery.mode, 'text');
  assert.throws(() => resolveConfig({ delivery: { mode: 'other' } }, {}));
  assert.throws(() => resolveConfig({}, { WECHAT_DELIVERY_MODE: 'other' }));
});

test('default text publisher remains fully compatible without the PDF shared package', async () => {
  const calls = [];
  const { server, url } = await listen(async (req, res) => {
    calls.push({ url: req.url, body: await receive(req) });
    ok(res, req.url === '/get_login_info' ? { user_id: 456 } : {});
  });
  try {
    const result = await publish([ARTICLE], config({ onebotUrl: url, env: { DSH_DIGEST_DELIVERY_MODULE: 'file:///missing/delivery' } }));
    assert.equal(result.usedFallback, false);
    assert.deepEqual(calls.map((call) => call.url), ['/get_login_info', '/send_group_forward_msg']);
    assert.equal(calls[1].body.group_id, 123);
    assert.equal(calls[1].body.messages[1].data.uin, '456');
    assert.ok(calls[1].body.messages[1].data.content[0].data.text.includes(renderItem(ARTICLE, 1)));
  } finally { server.close(); }
});

test('real shared PDF contains all required fields and uploads group file', { skip: !REAL_SHARED_MODULE && 'set WECHAT_TEST_DELIVERY_MODULE to the installed dsh-digest-delivery entry file URL' }, async () => {
  const calls = [];
  const { server, url } = await listen(async (req, res) => {
    calls.push({ url: req.url, body: await receive(req), authorization: req.headers.authorization });
    ok(res, req.url === '/get_login_info' ? { user_id: 456 } : { file_id: 'file-1' });
  });
  const env = { DSH_DIGEST_DELIVERY_MODULE: REAL_SHARED_MODULE };
  let digest;
  try {
    // Keep a direct mapping assertion independent of any PDF font implementation.
    const { digestFor } = await import('../../lib/pdf-delivery.mjs');
    digest = digestFor([ARTICLE], BASE);
    assert.deepEqual(digest.items[0], {
      title: '标题', source: '机器之心', url: 'https://example.org/a', publishedAt: '2026-12-05', summary: '摘要', extraFields: { 推荐理由: '推荐' },
    });
    const result = await publish([ARTICLE], config({ onebotUrl: url, onebotToken: 'fixture-token', delivery: { mode: 'pdf' }, env }));
    assert.ok(result);
  } finally { server.close(); }
  assert.deepEqual(calls.map((call) => call.url), ['/get_login_info', '/upload_group_file']);
  assert.equal(calls[1].authorization, 'Bearer fixture-token');
  assert.equal(calls[1].body.group_id, 123);
  assert.equal(calls[1].body.name, `${digest.title}-${digest.generatedAt.slice(0, 10)}.pdf`);
  assert.ok(calls[1].body.file.startsWith('base64://'));
  const pdf = Buffer.from(calls[1].body.file.slice('base64://'.length), 'base64');
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  assert.ok(pdf.length > 500);
});

test('PDF module override accepts raw and encoded Unicode local file URLs', async () => {
  const encoded = SHARED_MODULE;
  const calls = [];
  const { server, url } = await listen(async (req, res) => { await receive(req); calls.push(req.url); ok(res, { file_id: 'file-1' }); });
  try {
    for (const specifier of [decodeURI(encoded), encoded]) {
      const result = await publishPdf([ARTICLE], config({ onebotUrl: url, onebotToken: 'fixture-token', env: { DSH_DIGEST_DELIVERY_MODULE: specifier } }));
      assert.equal(result.status, 200);
    }
    assert.deepEqual(calls, ['/upload_group_file', '/upload_group_file']);
  } finally { server.close(); }
});

test('shared package contract renders PDF content before upload without a second upload', async () => {
  const calls = [];
  const { server, url } = await listen(async (req, res) => {
    const body = await receive(req); calls.push(body); ok(res, {});
  });
  try {
    await publishPdf([ARTICLE], config({
      onebotUrl: url,
      onebotToken: 'fixture-token',
      env: { DSH_DIGEST_DELIVERY_MODULE: SHARED_MODULE },
    }));
    const pdf = Buffer.from(calls[0].file, 'base64').toString('utf8');
    assert.deepEqual(calls.length, 1);
    for (const value of [ARTICLE.title, ARTICLE.source, ARTICLE.pubDate, ARTICLE.summary, ARTICLE.link, ARTICLE.reason]) assert.ok(pdf.includes(value));
  } finally { server.close(); }
});

test('missing shared package fails clearly and does not upload', async () => {
  const calls = [];
  const { server, url } = await listen(async (req, res) => { await receive(req); calls.push(req.url); ok(res, { user_id: 456 }); });
  try {
    await assert.rejects(publish([ARTICLE], config({ onebotUrl: url, delivery: { mode: 'pdf' }, env: { DSH_DIGEST_DELIVERY_MODULE: 'file:///tmp/dsh-curator-missing-delivery' } })), (error) => error instanceof PublishError && /dsh-digest-delivery/.test(error.message));
    assert.deepEqual(calls, ['/get_login_info']);
  } finally { server.close(); }
});

test('PDF transport rejects unsafe module overrides before OneBot login', async () => {
  const calls = [];
  const { server, url } = await listen(async (req, res) => { await receive(req); calls.push(req.url); ok(res, { user_id: 456 }); });
  try {
    const invalid = [
      'http://example.org/not-allowed',
      'file://example.org/not-allowed',
      'file://user@localhost/not-allowed',
      'file:///tmp/module.mjs?query=1',
      'file:///tmp/module.mjs#fragment',
      'file:///tmp/%00module.mjs',
      'file:///tmp/%E0%A4%A',
      'file:///tmp/module\n.mjs',
    ];
    for (const specifier of invalid) {
      await assert.rejects(publishPdf([ARTICLE], config({ onebotUrl: url, env: { DSH_DIGEST_DELIVERY_MODULE: specifier } })), (error) => {
        assert.ok(error instanceof PublishError);
        assert.match(error.message, /DSH_DIGEST_DELIVERY_MODULE/);
        return true;
      });
    }
    assert.deepEqual(calls, []);
  } finally { server.close(); }
});

test('unselected QQ account fails PDF without uploading', async () => {
  const calls = [];
  const { server, url } = await listen(async (req, res) => { await receive(req); calls.push(req.url); ok(res, { user_id: 0 }); });
  try {
    await assert.rejects(publish([ARTICLE], config({ onebotUrl: url, delivery: { mode: 'pdf' }, env: { DSH_DIGEST_DELIVERY_MODULE: SHARED_MODULE } })), (error) => error instanceof PublishError && /取不到机器人 QQ 号/.test(error.message));
    assert.deepEqual(calls, ['/get_login_info']);
  } finally { server.close(); }
});

test('PDF HTTP failures reject and do not mark run articles as sent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'curator-pdf-failure-'));
  const stateFile = join(dir, 'state.json');
  const previous = { date: '2026-12-05', sent: ['https://example.org/previous'], lastSentAt: '2026-12-05T01:00:00.000Z' };
  await writeFile(stateFile, JSON.stringify(previous));
  const calls = [];
  const { server, url } = await listen(async (req, res) => {
    await receive(req); calls.push(req.url);
    if (req.url === '/get_login_info') return ok(res, { user_id: 456 });
    res.writeHead(503); res.end('unavailable');
  });
  try {
    const result = await runPdf({ onebotUrl: url, stateFile, env: { DSH_DIGEST_DELIVERY_MODULE: SHARED_MODULE } });
    assert.equal(result.code, 1);
    assert.equal(result.pushed, false);
    assert.deepEqual(JSON.parse(await readFile(stateFile, 'utf8')), previous);
    assert.deepEqual(calls, ['/get_login_info', '/upload_group_file']);
  } finally { server.close(); }
});

test('PDF module load failures return code 1 without writing deduplication state', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'curator-pdf-load-failure-'));
  const stateFile = join(dir, 'state.json');
  const previous = { date: '2026-12-05', sent: ['https://example.org/previous'], lastSentAt: '2026-12-05T01:00:00.000Z' };
  await writeFile(stateFile, JSON.stringify(previous));
  const result = await runPdf({ onebotUrl: 'http://127.0.0.1:1', stateFile, env: { DSH_DIGEST_DELIVERY_MODULE: 'file:///definitely/missing/delivery.mjs' } });
  assert.equal(result.code, 1);
  assert.equal(result.pushed, false);
  assert.deepEqual(JSON.parse(await readFile(stateFile, 'utf8')), previous);
});

test('PDF success marks articles sent and rejects an invalid group before upload', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'curator-pdf-success-'));
  const stateFile = join(dir, 'state.json');
  const calls = [];
  const { server, url } = await listen(async (req, res) => {
    const body = await receive(req); calls.push({ url: req.url, body });
    ok(res, req.url === '/get_login_info' ? { user_id: 456 } : {});
  });
  try {
    const result = await runPdf({ onebotUrl: url, stateFile, env: { DSH_DIGEST_DELIVERY_MODULE: SHARED_MODULE } });
    assert.equal(result.code, 0);
    assert.equal(result.pushed, true);
    assert.deepEqual(JSON.parse(await readFile(stateFile, 'utf8')).sent, ['https://example.org/previous', 'https://example.org/article']);
    assert.deepEqual(calls.map((call) => call.url), ['/get_login_info', '/upload_group_file']);
    assert.equal(calls[1].body.group_id, 123);
    const uploaded = Buffer.from(calls[1].body.file, 'base64').toString('utf8');
    assert.ok(uploaded.includes('标题'));
    assert.ok(uploaded.includes('https://example.org/article'));
    if (REAL_SHARED_MODULE) {
      const previous = await readFile(stateFile, 'utf8');
      await assert.rejects(publish([ARTICLE], config({ onebotUrl: url, groupId: undefined, userId: 456, onebotToken: 'fixture-token', env: { DSH_DIGEST_DELIVERY_MODULE: REAL_SHARED_MODULE } })), (error) => {
        assert.ok(error instanceof PublishError);
        assert.equal(error.code, 'PUBLISH_ERROR');
        assert.equal(error.message, 'OneBot 群号无效');
        assert.equal(error.cause, undefined);
        return true;
      });
      assert.deepEqual(calls.map((call) => call.url), ['/get_login_info', '/upload_group_file']);
      assert.equal(await readFile(stateFile, 'utf8'), previous);
    }
  } finally { server.close(); }
});

const RSS = `<?xml version="1.0"?><rss><channel><item><title>标题</title><link>https://example.org/article</link><pubDate>2026-12-05T08:00:00Z</pubDate><description>真实摘要</description></item></channel></rss>`;
async function runPdf({ onebotUrl, stateFile, env, onebotToken = 'fixture-token' }) {
  await writeFile(stateFile, JSON.stringify({ date: '2026-12-05', sent: ['https://example.org/previous'], lastSentAt: '2026-12-05T01:00:00.000Z' }));
  const { server, url } = await listen((_req, res) => { res.writeHead(200, { 'content-type': 'application/rss+xml' }); res.end(RSS); });
  try {
    return await run({
      send: true, noLlm: true, date: '2026-12-05',
      config: {
        rssBase: url, stateFile, sendEnabled: true, groupId: 123, onebotUrl, onebotToken,
        feeds: [{ name: '机器之心', id: '51e92aad2728acdd1fda7314be32b16639353001' }],
        delivery: { mode: 'pdf' },
      }, env, logger: () => {},
    });
  } finally { server.close(); }
}

test('PDF delivery rejects an empty OneBot token before any upload', async () => {
  const calls = [];
  const { server, url } = await listen(async (req, res) => { await receive(req); calls.push(req.url); ok(res, { user_id: 456 }); });
  try {
    await assert.rejects(publishPdf([ARTICLE], config({ onebotUrl: url, onebotToken: '', env: { DSH_DIGEST_DELIVERY_MODULE: SHARED_MODULE } })), (error) => {
      assert.ok(error instanceof PublishError);
      assert.equal(error.details?.reason, 'MISSING_ONEBOT_TOKEN');
      assert.equal(error.details?.field, 'onebotToken');
      assert.equal(error.details?.env, 'WECHAT_ONEBOT_TOKEN');
      assert.match(error.message, /WECHAT_ONEBOT_TOKEN/);
      return true;
    });
    assert.deepEqual(calls, []);
  } finally { server.close(); }
});

test('PDF run without a token returns code 1 and keeps deduplication state', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'curator-pdf-no-token-'));
  const stateFile = join(dir, 'state.json');
  const previous = { date: '2026-12-05', sent: ['https://example.org/previous'], lastSentAt: '2026-12-05T01:00:00.000Z' };
  await writeFile(stateFile, JSON.stringify(previous));
  const calls = [];
  const { server, url } = await listen(async (req, res) => { await receive(req); calls.push(req.url); ok(res, { user_id: 456 }); });
  try {
    const result = await runPdf({ onebotUrl: url, stateFile, onebotToken: '', env: { DSH_DIGEST_DELIVERY_MODULE: SHARED_MODULE } });
    assert.equal(result.code, 1);
    assert.equal(result.pushed, false);
    assert.deepEqual(JSON.parse(await readFile(stateFile, 'utf8')), previous);
    assert.deepEqual(calls, ['/get_login_info']);
  } finally { server.close(); }
});
