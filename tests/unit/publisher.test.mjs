/**
 * 测试 publisher.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  onebotPost, splitByLimit, renderItem, buildForwardNodes, getLoginUin, publish,
} from '../../lib/publisher.mjs';
import { PublishError } from '../../lib/errors.mjs';

// ── splitByLimit ────────────────────────────────────────────────────

test('splitByLimit：短文本原样返回', () => {
  assert.deepEqual(splitByLimit('short', 100), ['short']);
});

test('splitByLimit：limit=0 不拆分', () => {
  assert.deepEqual(splitByLimit('any text here', 0), ['any text here']);
});

test('splitByLimit：优先在换行处切分', () => {
  const text = 'a\nb\nc\nd\ne';
  const r = splitByLimit(text, 4);
  assert.ok(r.every((chunk) => chunk.length <= 4));
  assert.equal(r.join('').replace(/\n/g, ''), 'abcde');
});

test('splitByLimit：长无换行文本硬切', () => {
  const text = 'a'.repeat(50);
  const r = splitByLimit(text, 20);
  assert.ok(r.every((c) => c.length <= 20));
  assert.equal(r.join(''), text);
});

// ── renderItem ──────────────────────────────────────────────────────

test('renderItem：完整字段', () => {
  const r = renderItem({
    source: 'A', title: '标题', link: 'https://x', reason: '值得读', summary: '这是摘要',
  }, 1);
  assert.ok(r.includes('1. 《标题》'));
  assert.ok(r.includes('来源：A'));
  assert.ok(r.includes('https://x'));
  assert.ok(r.includes('推荐理由：值得读'));
  assert.ok(r.includes('内容摘要：这是摘要'));
});

test('renderItem：无 reason/summary 时不显示', () => {
  const r = renderItem({
    source: 'B', title: 'T', link: 'L', reason: '', summary: '',
  }, 2);
  assert.ok(!r.includes('推荐理由'));
  assert.ok(!r.includes('内容摘要'));
});

// ── buildForwardNodes ───────────────────────────────────────────────

test('buildForwardNodes：包含 head 节点', () => {
  const items = [
    { source: 'A', title: 'a', link: 'l1', reason: '', summary: '' },
  ];
  const nodes = buildForwardNodes(items, {
    nodeName: 'bot', nodeUin: '12345', nodeCharLimit: 1800, date: '2025-12-04',
  });
  assert.equal(nodes[0].type, 'node');
  assert.ok(nodes[0].data.content[0].data.text.includes('1 篇'));
  assert.ok(nodes[0].data.content[0].data.text.includes('2025-12-04'));
  assert.equal(nodes[0].data.uin, '12345');
  // 1 head + 1 文章 = 2 个节点
  assert.equal(nodes.length, 2);
});

test('buildForwardNodes：超长文章被拆分', () => {
  const longText = 'x'.repeat(5000);
  const items = [{ source: 'A', title: 'a', link: 'l1', reason: '', summary: longText }];
  const nodes = buildForwardNodes(items, {
    nodeName: 'bot', nodeUin: '1', nodeCharLimit: 1800, date: '2025-12-04',
  });
  // head(1) + 文章被拆分（>1） = >2
  assert.ok(nodes.length > 2);
});

// ── onebotPost + getLoginUin + publish 集成 ──────────────────────────

test('onebotPost：非法 URL 抛 PublishError', async () => {
  await assert.rejects(
    () => onebotPost({ baseUrl: 'not-a-url' }, 'x', {}),
    PublishError,
  );
});

test('getLoginUin：返回 user_id 字符串', async () => {
  const server = createServer((req, res) => {
    if (req.url === '/get_login_info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: 998877 } }));
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const uin = await getLoginUin({ baseUrl: `http://127.0.0.1:${port}` });
    assert.equal(uin, '998877');
  } finally {
    server.close();
  }
});

test('getLoginUin：取不到 user_id 抛 PublishError', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200);
    res.end(JSON.stringify({ status: 'ok', retcode: 0, data: {} }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    await assert.rejects(
      () => getLoginUin({ baseUrl: `http://127.0.0.1:${port}` }),
      PublishError,
    );
  } finally {
    server.close();
  }
});

test('publish：send_group_forward_msg 一次成功', async () => {
  const calls = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      calls.push({ url: req.url, body: JSON.parse(body) });
      if (req.url === '/get_login_info') {
        res.writeHead(200);
        res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: 1 } }));
      } else if (req.url === '/send_group_forward_msg') {
        res.writeHead(200);
        res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 1 } }));
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const r = await publish(
      [{ source: 'A', title: 'a', link: 'l', reason: '', summary: '' }],
      {
        onebotUrl: `http://127.0.0.1:${port}`,
        sendEnabled: true, groupId: 999, nodeName: 'bot', nodeCharLimit: 1800,
      },
    );
    assert.equal(r.usedFallback, false);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].body.group_id, 999);
    assert.ok(Array.isArray(calls[1].body.messages));
  } finally {
    server.close();
  }
});

test('publish：send_group_forward_msg 失败时兜底 send_forward_msg', async () => {
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(req.url);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url === '/get_login_info') {
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: 1 } }));
    } else if (req.url === '/send_group_forward_msg') {
      res.end(JSON.stringify({ status: 'failed', retcode: 1404 }));
    } else if (req.url === '/send_forward_msg') {
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 1 } }));
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const r = await publish(
      [{ source: 'A', title: 'a', link: 'l', reason: '', summary: '' }],
      { onebotUrl: `http://127.0.0.1:${port}`, sendEnabled: true, groupId: 1, nodeName: 'x', nodeCharLimit: 1800 },
    );
    assert.equal(r.usedFallback, true);
    assert.ok(calls.includes('/send_forward_msg'));
  } finally {
    server.close();
  }
});

test('publish：一般发送失败不切换 action，避免重复发送', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200);
    if (req.url === '/get_login_info') {
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: 1 } }));
    } else {
      res.end(JSON.stringify({ status: 'failed', retcode: 1 }));
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    await assert.rejects(
      () => publish(
        [{ source: 'A', title: 'a', link: 'l', reason: '', summary: '' }],
        { onebotUrl: `http://127.0.0.1:${port}`, sendEnabled: true, groupId: 1, nodeName: 'x', nodeCharLimit: 1800 },
      ),
      PublishError,
    );
  } finally {
    server.close();
  }
});

test('publish：items 为空抛 PublishError', async () => {
  await assert.rejects(
    () => publish([], { onebotUrl: 'http://x', sendEnabled: true, groupId: 1, nodeName: 'x', nodeCharLimit: 1800 }),
    PublishError,
  );
});

test('onebotPost：非 JSON 响应抛 PublishError', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html>not json</html>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    await assert.rejects(
      () => onebotPost({ baseUrl: `http://127.0.0.1:${port}` }, 'get_login_info', {}),
      (e) => e instanceof PublishError && /非 JSON/.test(e.message),
    );
  } finally {
    server.close();
  }
});
