import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { buildForwardNodes, FetchError, parseFeed } from '../../lib/index.mjs';
import { requestText } from '../../lib/http.mjs';

async function loopback(t, handler) {
  const server = createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}`;
}

const opts = { method: 'GET', timeoutMs: 400, maxBytes: 16, maxRedirects: 2 };

test('限制响应大小与编码，忽略状态错误的响应体，拒绝跟随跨源重定向', async (t) => {
  let otherCalls = 0;
  const other = await loopback(t, (_req, res) => { otherCalls++; res.end('not expected'); });
  const url = await loopback(t, (req, res) => {
    if (req.url === '/big') { res.write('a'.repeat(25)); res.end(); }
    else if (req.url === '/compressed') { res.setHeader('Content-Encoding', 'gzip'); res.end('not read'); }
    else if (req.url === '/redirect') res.writeHead(302, { Location: other }).end();
    else res.writeHead(503).end('do not log this');
  });
  await assert.rejects(requestText(`${url}/big`, opts), /字节上限/);
  await assert.rejects(requestText(`${url}/compressed`, opts), /编码不支持/);
  await assert.rejects(requestText(`${url}/redirect`, opts), /拒绝跨源重定向/);
  assert.equal(otherCalls, 0);
  const failure = await requestText(`${url}/unavailable`, opts);
  assert.equal(failure.status, 503);
  assert.equal(failure.body, '');
});

test('分段缓慢响应不会重置 HTTP 总时限', { timeout: 4000 }, async (t) => {
  const url = await loopback(t, (_req, res) => {
    res.write('start');
    const timer = setInterval(() => res.write('.'), 10);
    res.on('close', () => clearInterval(timer));
  });
  await assert.rejects(requestText(url, { ...opts, timeoutMs: 80, maxBytes: 8192 }), /请求超时/);
});

test('RSS 拒绝 DTD、非 HTTP 链接，正文和 OneBot CQ 文本不可执行', () => {
  assert.throws(() => parseFeed('<!DOCTYPE rss [<!ENTITY local "not allowed">]><rss/>', '测试源'), FetchError);
  const item = (title, link) => `<item><title>${title}</title><link>${link}</link><description><![CDATA[<script>no()</script><p>正文</p>]]></description></item>`;
  const [valid, ...rest] = parseFeed(`<rss><channel>${item('拒绝', 'javascript:noop()')}${item('[CQ:at,qq=all]', 'https://example.invalid/a#one')}</channel></rss>`, '测试源');
  assert.equal(rest.length, 0);
  assert.equal(valid.link, 'https://example.invalid/a');
  assert.equal(valid.text, '正文');
  const nodes = buildForwardNodes([valid], { nodeName: 'bot', nodeUin: '1', nodeCharLimit: 1800 });
  const segments = nodes.flatMap((node) => node.data.content);
  assert.ok(segments.every((segment) => segment.type === 'text'));
  assert.ok(segments.some((segment) => segment.data.text.includes('[CQ:at,qq=all]')));
});
