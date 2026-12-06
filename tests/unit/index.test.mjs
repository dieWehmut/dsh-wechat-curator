/**
 * 测试 index.mjs：端到端 run()，用本地 server mock RSS / LLM / OneBot。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { run, apply } from '../../lib/index.mjs';

const SAMPLE_XML = `<?xml version="1.0"?>
<rss><channel>
<item><title>T1</title><link>https://x/1</link><description>d1</description></item>
<item><title>T2</title><link>https://x/2</link><description>d2</description></item>
<item><title>T3</title><link>https://x/3</link><description>d3</description></item>
</channel></rss>`;

function mkTmp() {
  return mkdtempSync(join(tmpdir(), 'wd-idx-'));
}

test('run：dry-run + noLlm，不写状态', async () => {
  const rss = createServer((req, res) => { res.writeHead(200); res.end(SAMPLE_XML); });
  await new Promise((r) => rss.listen(0, '127.0.0.1', r));
  const port = rss.address().port;
  const dir = mkTmp();
  const stateFile = join(dir, 'state.json');
  try {
    const r = await run({
      dryRun: true,
      noLlm: true,
      pickCount: 2,
      config: {
        rssBase: `http://127.0.0.1:${port}`,
        stateFile,
        feeds: [{ name: 'A', id: 'x' }],
      },
      env: {},
      logger: () => {},
    });
    assert.equal(r.code, 0);
    assert.equal(r.fetched, 3);
    assert.equal(r.fresh, 3);
    assert.equal(r.picked, 2);
    assert.equal(r.pushed, false);
    assert.equal(r.llmFailed, false);
    assert.equal(r.items.length, 2);
    assert.ok(!existsSync(stateFile), 'dry-run 不应写状态');
  } finally {
    rss.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run：dry-run + LLM 成功', async () => {
  const rss = createServer((req, res) => { res.writeHead(200); res.end(SAMPLE_XML); });
  const llm = createServer((req, res) => {
    res.writeHead(200);
    res.end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ picks: [{ index: 0, reason: 'r', summary: 's' }] }) } }],
    }));
  });
  await new Promise((r) => rss.listen(0, '127.0.0.1', r));
  await new Promise((r) => llm.listen(0, '127.0.0.1', r));
  const dir = mkTmp();
  try {
    const r = await run({
      dryRun: true,
      pickCount: 1,
      config: {
        rssBase: `http://127.0.0.1:${rss.address().port}`,
        llmMode: 'http',
        llmBase: `http://127.0.0.1:${llm.address().port}`,
        llmModel: 'm',
        stateFile: join(dir, 's.json'),
        feeds: [{ name: 'A', id: 'x' }],
      },
      env: {},
      logger: () => {},
    });
    assert.equal(r.code, 0);
    assert.equal(r.picked, 1);
    assert.equal(r.items[0].reason, 'r');
    assert.equal(r.llmFailed, false);
  } finally {
    rss.close(); llm.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run：LLM 失败时降级为标题模式（code=3）', async () => {
  const rss = createServer((req, res) => { res.writeHead(200); res.end(SAMPLE_XML); });
  const llm = createServer((req, res) => { res.writeHead(500); res.end('boom'); });
  await new Promise((r) => rss.listen(0, '127.0.0.1', r));
  await new Promise((r) => llm.listen(0, '127.0.0.1', r));
  const dir = mkTmp();
  try {
    const r = await run({
      dryRun: true,
      pickCount: 2,
      config: {
        rssBase: `http://127.0.0.1:${rss.address().port}`,
        llmMode: 'http',
        llmBase: `http://127.0.0.1:${llm.address().port}`,
        llmModel: 'm',
        stateFile: join(dir, 's.json'),
        feeds: [{ name: 'A', id: 'x' }],
      },
      env: {},
      logger: () => {},
    });
    assert.equal(r.code, 3);
    assert.equal(r.llmFailed, true);
    assert.equal(r.picked, 2);
  } finally {
    rss.close(); llm.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run：所有源失败返回 code=2', async () => {
  const rss = createServer((req, res) => { res.writeHead(500); res.end('boom'); });
  await new Promise((r) => rss.listen(0, '127.0.0.1', r));
  const dir = mkTmp();
  try {
    const r = await run({
      dryRun: true,
      noLlm: true,
      config: {
        rssBase: `http://127.0.0.1:${rss.address().port}`,
        stateFile: join(dir, 's.json'),
        feeds: [{ name: 'A', id: 'x' }],
      },
      env: {},
      logger: () => {},
    });
    assert.equal(r.code, 2);
    assert.equal(r.fetched, 0);
  } finally {
    rss.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run：去重过滤已推送 link', async () => {
  const rss = createServer((req, res) => { res.writeHead(200); res.end(SAMPLE_XML); });
  await new Promise((r) => rss.listen(0, '127.0.0.1', r));
  const dir = mkTmp();
  const stateFile = join(dir, 's.json');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(stateFile, JSON.stringify({
    date: (() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; })(),
    sent: ['https://x/1', 'https://x/2'],
    lastSentAt: null,
  }));
  try {
    const r = await run({
      dryRun: true, noLlm: true, send: true, pickCount: 5,
      config: {
        rssBase: `http://127.0.0.1:${rss.address().port}`,
        stateFile, feeds: [{ name: 'A', id: 'x' }],
      },
      env: {},
      logger: () => {},
    });
    assert.equal(r.fresh, 1);
    assert.equal(r.items[0].link, 'https://x/3');
  } finally {
    rss.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run：force 忽略去重', async () => {
  const rss = createServer((req, res) => { res.writeHead(200); res.end(SAMPLE_XML); });
  await new Promise((r) => rss.listen(0, '127.0.0.1', r));
  const dir = mkTmp();
  const stateFile = join(dir, 's.json');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(stateFile, JSON.stringify({
    date: (() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; })(),
    sent: ['https://x/1', 'https://x/2', 'https://x/3'],
    lastSentAt: null,
  }));
  try {
    const r = await run({
      dryRun: true, noLlm: true, force: true, pickCount: 5,
      config: {
        rssBase: `http://127.0.0.1:${rss.address().port}`,
        stateFile, feeds: [{ name: 'A', id: 'x' }],
      },
      env: {},
      logger: () => {},
    });
    assert.equal(r.fresh, 3);
  } finally {
    rss.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run：全部已推送时返回 code=0 且 picked=0', async () => {
  const rss = createServer((req, res) => { res.writeHead(200); res.end(SAMPLE_XML); });
  await new Promise((r) => rss.listen(0, '127.0.0.1', r));
  const dir = mkTmp();
  const stateFile = join(dir, 's.json');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(stateFile, JSON.stringify({
    date: (() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; })(),
    sent: ['https://x/1', 'https://x/2', 'https://x/3'],
    lastSentAt: null,
  }));
  try {
    const r = await run({
      dryRun: true, noLlm: true, send: true, pickCount: 5,
      config: {
        rssBase: `http://127.0.0.1:${rss.address().port}`,
        stateFile, feeds: [{ name: 'A', id: 'x' }],
      },
      env: {},
      logger: () => {},
    });
    assert.equal(r.code, 0);
    assert.equal(r.picked, 0);
  } finally {
    rss.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run：完整推送链路（含状态写入）', async () => {
  const rss = createServer((req, res) => { res.writeHead(200); res.end(SAMPLE_XML); });
  const onebot = createServer((req, res) => {
    res.writeHead(200);
    if (req.url === '/get_login_info') {
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: 1 } }));
    } else {
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 1 } }));
    }
  });
  await new Promise((r) => rss.listen(0, '127.0.0.1', r));
  await new Promise((r) => onebot.listen(0, '127.0.0.1', r));
  const dir = mkTmp();
  const stateFile = join(dir, 's.json');
  try {
    const r = await run({
      noLlm: true, send: true, pickCount: 2,
      config: {
        rssBase: `http://127.0.0.1:${rss.address().port}`,
        onebotUrl: `http://127.0.0.1:${onebot.address().port}`,
        sendEnabled: true, groupId: 999,
        stateFile, feeds: [{ name: 'A', id: 'x' }],
      },
      env: {},
      logger: () => {},
    });
    assert.equal(r.code, 0);
    assert.equal(r.pushed, true);
    assert.ok(existsSync(stateFile));
    const saved = JSON.parse(readFileSync(stateFile, 'utf8'));
    assert.equal(saved.sent.length, 2);
    assert.ok(saved.lastSentAt);
  } finally {
    rss.close(); onebot.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run：推送失败返回 code=1', async () => {
  const rss = createServer((req, res) => { res.writeHead(200); res.end(SAMPLE_XML); });
  const onebot = createServer((req, res) => {
    res.writeHead(200);
    if (req.url === '/get_login_info') {
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: 1 } }));
    } else {
      res.end(JSON.stringify({ status: 'failed', retcode: 1 }));
    }
  });
  await new Promise((r) => rss.listen(0, '127.0.0.1', r));
  await new Promise((r) => onebot.listen(0, '127.0.0.1', r));
  const dir = mkTmp();
  try {
    const r = await run({
      noLlm: true, send: true, pickCount: 1,
      config: {
        rssBase: `http://127.0.0.1:${rss.address().port}`,
        onebotUrl: `http://127.0.0.1:${onebot.address().port}`,
        sendEnabled: true, groupId: 999,
        stateFile: join(dir, 's.json'),
        feeds: [{ name: 'A', id: 'x' }],
      },
      env: {},
      logger: () => {},
    });
    assert.equal(r.code, 1);
    assert.equal(r.pushed, false);
  } finally {
    rss.close(); onebot.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run：配置错误返回 code=2', async () => {
  const r = await run({
    config: { feeds: [] },
    env: {},
    logger: () => {},
  });
  assert.equal(r.code, 2);
});

test('apply：不允许把凭证写入 Host 插件配置', () => {
  assert.throws(() => apply({}, { llmKey: 'fixture-only' }), /专用环境变量/);
  assert.throws(() => apply({}, { onebotToken: 'fixture-only' }), /专用环境变量/);
});

test('run：force 发送成功仍写入去重状态', async () => {
  const rss = createServer((req, res) => { res.writeHead(200); res.end(SAMPLE_XML); });
  const onebot = createServer((req, res) => {
    res.writeHead(200);
    if (req.url === '/get_login_info') {
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: 1 } }));
    } else {
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 1 } }));
    }
  });
  await new Promise((r) => rss.listen(0, '127.0.0.1', r));
  await new Promise((r) => onebot.listen(0, '127.0.0.1', r));
  const dir = mkTmp();
  const stateFile = join(dir, 's.json');
  try {
    const r = await run({
      noLlm: true, force: true, send: true, pickCount: 2,
      config: {
        rssBase: `http://127.0.0.1:${rss.address().port}`,
        onebotUrl: `http://127.0.0.1:${onebot.address().port}`,
        sendEnabled: true, groupId: 999, stateFile, feeds: [{ name: 'A', id: 'x' }],
      },
      env: {},
      logger: () => {},
    });
    assert.equal(r.code, 0);
    assert.equal(r.pushed, true);
    assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).sent.length, 2);
  } finally {
    rss.close(); onebot.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run：请求发送但未启用时，在任何网络请求前拒绝', async () => {
  const messages = [];
  const result = await run({
    send: true, env: {}, logger: (_level, text) => messages.push(text),
    config: { rssBase: 'http://127.0.0.1:1' },
  });
  assert.equal(result.code, 2);
  assert.equal(result.pushed, false);
  assert.deepEqual(messages, ['发送请求被拒绝：未启用 OneBot 发送']);
});

test('run：未确认回执（data 为 null / 缺失 / async）不写去重状态', async () => {
  const payloads = [
    { status: 'ok', retcode: 0, data: null },
    { status: 'ok', retcode: 0 },
    { status: 'async', retcode: 0, data: { message_id: 1 } },
  ];
  for (const payload of payloads) {
    const rss = createServer((req, res) => { res.writeHead(200); res.end(SAMPLE_XML); });
    const onebot = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/get_login_info') {
        res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: 1 } }));
      } else {
        res.end(JSON.stringify(payload));
      }
    });
    await new Promise((r) => rss.listen(0, '127.0.0.1', r));
    await new Promise((r) => onebot.listen(0, '127.0.0.1', r));
    const dir = mkTmp();
    const stateFile = join(dir, 's.json');
    try {
      const r = await run({
        noLlm: true, send: true, pickCount: 1,
        config: {
          rssBase: `http://127.0.0.1:${rss.address().port}`,
          onebotUrl: `http://127.0.0.1:${onebot.address().port}`,
          sendEnabled: true, groupId: 999,
          stateFile, feeds: [{ name: 'A', id: 'x' }],
        },
        env: {},
        logger: () => {},
      });
      const label = JSON.stringify(payload);
      assert.equal(r.code, 1, label);
      assert.equal(r.pushed, false, label);
      assert.equal(existsSync(stateFile), false, label);
    } finally {
      rss.close(); onebot.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
