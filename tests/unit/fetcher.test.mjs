/**
 * 测试 fetcher.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  httpGet, decodeEntities, stripHtml, unwrapCdata, parseFeed, fetchFeed, fetchAll,
} from '../../lib/fetcher.mjs';
import { FetchError } from '../../lib/errors.mjs';

// ── 纯函数 ────────────────────────────────────────────────────────

test('decodeEntities：常见实体', () => {
  assert.equal(decodeEntities('&lt;a&gt; &amp; &quot;b&quot;'), '<a> & "b"');
  assert.equal(decodeEntities('&nbsp;x&#39;y&#39;'), " x'y'");
});

test('decodeEntities：数字实体', () => {
  assert.equal(decodeEntities('&#65;'), 'A');
  assert.equal(decodeEntities('&#x41;'), 'A');
});

test('decodeEntities：非法输入容错', () => {
  assert.equal(decodeEntities(''), '');
  assert.equal(decodeEntities(null), '');
  assert.equal(decodeEntities(undefined), '');
});

test('stripHtml：基本标签', () => {
  assert.equal(stripHtml('<p>Hello <b>World</b></p>'), 'Hello World');
});

test('stripHtml：移除 script/style', () => {
  assert.equal(stripHtml('<style>x{}</style><script>bad()</script><p>ok</p>'), 'ok');
});

test('stripHtml：br 转换行', () => {
  assert.equal(stripHtml('a<br>b<br/>c'), 'a\nb\nc');
});

test('stripHtml：空输入', () => {
  assert.equal(stripHtml(''), '');
  assert.equal(stripHtml(null), '');
});

test('unwrapCdata：包裹的 CDATA', () => {
  assert.equal(unwrapCdata('<![CDATA[hello <world>]]>'), 'hello <world>');
  assert.equal(unwrapCdata('  <![CDATA[hi]]>  '), 'hi');
});

test('unwrapCdata：非 CDATA 原样返回', () => {
  assert.equal(unwrapCdata('plain'), 'plain');
});

// ── parseFeed ─────────────────────────────────────────────────────

const SAMPLE_XML = `<?xml version="1.0"?>
<rss version="2.0"><channel>
<item>
  <title><![CDATA[第一篇文章]]></title>
  <link>https://mp.weixin.qq.com/s/AAA</link>
  <pubDate>Mon, 01 Dec 2025 08:00:00 GMT</pubDate>
  <description><![CDATA[<p>描述内容</p>]]></description>
</item>
<item>
  <title>第二篇</title>
  <link>https://mp.weixin.qq.com/s/BBB</link>
  <pubDate>Mon, 01 Dec 2025 09:00:00 GMT</pubDate>
  <content:encoded><![CDATA[<p>正文内容</p><script>evil()</script>]]></content:encoded>
</item>
<item>
  <title>无链接（应被跳过）</title>
</item>
</channel></rss>`;

test('parseFeed：解析多个 item', () => {
  const items = parseFeed(SAMPLE_XML, '测试号');
  assert.equal(items.length, 2);
  assert.equal(items[0].source, '测试号');
  assert.equal(items[0].title, '第一篇文章');
  assert.equal(items[0].link, 'https://mp.weixin.qq.com/s/AAA');
  assert.equal(items[0].text, '描述内容');
  assert.equal(items[1].text, '正文内容'); // script 被移除
});

test('parseFeed：textSliceLen 截断', () => {
  const items = parseFeed(SAMPLE_XML, 'x', { textSliceLen: 2 });
  assert.equal(items[0].text.length, 2);
});

test('parseFeed：空 XML 返回空数组', () => {
  assert.deepEqual(parseFeed('', 'x'), []);
  assert.deepEqual(parseFeed('<rss></rss>', 'x'), []);
});

test('parseFeed：接受超过 1MiB 的大型 feed，仍有 4MiB 上限', () => {
  const largeDescription = `<description><![CDATA[${'a'.repeat(2_300_000)}]]></description>`;
  const xml = `<rss><channel><item><title>大 feed</title><link>https://example.com/large</link>${largeDescription}</item></channel></rss>`;
  assert.ok(Buffer.byteLength(xml) > 1024 * 1024);
  const [item] = parseFeed(xml, '测试号', { textSliceLen: 6000 });
  assert.equal(item.title, '大 feed');
  assert.equal(item.text.length, 6000);
  assert.throws(() => parseFeed(xml.padEnd(4 * 1024 * 1024 + 1), '测试号'), /RSS 超出字节上限/);
});

// ── HTTP 集成（用本地 server）────────────────────────────────────

test('httpGet：200 + 文本', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('hello');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const r = await httpGet(`http://127.0.0.1:${port}/x`);
    assert.equal(r.status, 200);
    assert.equal(r.body, 'hello');
  } finally {
    server.close();
  }
});

test('httpGet：跟随重定向', async () => {
  const server = createServer((req, res) => {
    if (req.url === '/start') {
      res.writeHead(302, { Location: '/end' });
      res.end();
    } else {
      res.writeHead(200);
      res.end('final');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const r = await httpGet(`http://127.0.0.1:${port}/start`);
    assert.equal(r.status, 200);
    assert.equal(r.body, 'final');
  } finally {
    server.close();
  }
});

test('httpGet：非法 URL 抛 FetchError', async () => {
  await assert.rejects(() => httpGet('not-a-url'), FetchError);
});

test('httpGet：连接失败抛 FetchError', async (t) => {
  const server = createServer((req) => req.socket.destroy());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  await assert.rejects(() => httpGet(`http://127.0.0.1:${server.address().port}/x`, { timeoutMs: 500 }), FetchError);
});

test('fetchFeed：HTTP 非 200 抛 FetchError', async () => {
  const server = createServer((req, res) => {
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    await assert.rejects(
      () => fetchFeed({ name: 'x', id: 'abc' }, { rssBase: `http://127.0.0.1:${port}` }),
      FetchError,
    );
  } finally {
    server.close();
  }
});

test('fetchFeed：成功路径', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/rss+xml' });
    res.end(SAMPLE_XML);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const items = await fetchFeed({ name: '测试', id: 'feed-id' }, { rssBase: `http://127.0.0.1:${port}` });
    assert.equal(items.length, 2);
    assert.equal(items[0].source, '测试');
  } finally {
    server.close();
  }
});

test('fetchFeed：HTTP Content-Length 大于 1MiB 的 feed 可正常抓取', async (t) => {
  const xml = `<rss><channel><item><title>大 feed</title><link>https://example.com/large</link><description><![CDATA[${'a'.repeat(2_300_000)}]]></description></item></channel></rss>`;
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/rss+xml', 'Content-Length': Buffer.byteLength(xml) });
    res.end(xml);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const items = await fetchFeed({ name: '大 feed', id: 'large' }, { rssBase: `http://127.0.0.1:${server.address().port}` });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, '大 feed');
});

test('fetchAll：单源失败不影响其他', async () => {
  let n = 0;
  const server = createServer((req, res) => {
    n++;
    if (req.url.includes('good')) {
      res.writeHead(200);
      res.end(SAMPLE_XML);
    } else {
      res.writeHead(500);
      res.end('boom');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const errs = [];
    const r = await fetchAll(
      [{ name: '好', id: 'good' }, { name: '坏', id: 'bad' }],
      {
        rssBase: `http://127.0.0.1:${port}`,
        onError: (feed, err) => errs.push({ feed, err }),
      },
    );
    assert.equal(n, 2);
    assert.deepEqual(r.sources.map(({ source, status }) => [source, status]), [['好', 'ok'], ['坏', 'failed']]);
    assert.equal(r.articles.length, 2);
    assert.equal(r.failures.length, 1);
    assert.equal(errs.length, 1);
    assert.equal(errs[0].feed.name, '坏');
  } finally {
    server.close();
  }
});
