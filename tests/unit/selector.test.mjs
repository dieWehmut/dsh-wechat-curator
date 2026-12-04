/**
 * 测试 selector.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  buildPrompt, extractJson, chatCompletions, selectWithLlm, fallbackPick,
} from '../../lib/selector.mjs';
import { LlmError } from '../../lib/errors.mjs';

const CANDS = [
  { source: 'A', title: '文章1', link: 'https://a/1', pubDate: '', text: '正文1'.repeat(500) },
  { source: 'B', title: '文章2', link: 'https://a/2', pubDate: '', text: '正文2' },
  { source: 'C', title: '文章3', link: 'https://a/3', pubDate: '', text: '正文3' },
];

test('buildPrompt：包含索引和标题', () => {
  const p = JSON.parse(buildPrompt(CANDS, { pickCount: 2 }));
  assert.deepEqual(p.candidates.map((candidate) => candidate.index), [0, 1, 2]);
  assert.equal(p.candidates[0].title, '文章1');
  assert.equal(p.maxPicks, 2);
  assert.equal(p.candidates[0].link, undefined);
});

test('buildPrompt：正文节选截断', () => {
  const p = buildPrompt(CANDS, { pickCount: 1, promptSliceLen: 10 });
  // 第一篇正文很长，被截断为 10 字
  assert.ok(p.includes('正文1正文1正')); // 前 10 字符
});

test('extractJson：纯 JSON', () => {
  const r = extractJson('{"picks":[]}');
  assert.deepEqual(r, { picks: [] });
});

test('extractJson：带 markdown 代码块', () => {
  const r = extractJson('```json\n{"picks":[{"index":0}]}\n```');
  assert.deepEqual(r, { picks: [{ index: 0 }] });
});

test('extractJson：不从带杂讯的模型响应中猜测 JSON', () => {
  assert.throws(() => extractJson('这是回答：{"picks":[]} 完毕'), LlmError);
});

test('extractJson：无 JSON 抛 LlmError', () => {
  assert.throws(() => extractJson('hello'), LlmError);
  assert.throws(() => extractJson(''), LlmError);
});

test('extractJson：非法 JSON 抛 LlmError', () => {
  assert.throws(() => extractJson('{bad json}'), LlmError);
});

test('fallbackPick：取前 N', () => {
  const r = fallbackPick(CANDS, { pickCount: 2 });
  assert.equal(r.length, 2);
  assert.match(r[0].reason, /规则推荐/);
  assert.match(r[0].summary, /正文节选：正文1/);
  assert.equal(r[0].link, 'https://a/1');
});

test('fallbackPick：候选不足取全部', () => {
  const r = fallbackPick(CANDS.slice(0, 1), { pickCount: 5 });
  assert.equal(r.length, 1);
});

test('selectWithLlm：候选为空抛 LlmError', async () => {
  await assert.rejects(() => selectWithLlm([], { llmBase: 'http://x', llmModel: 'm', pickCount: 1 }), LlmError);
});

test('chatCompletions：非法 base 抛 LlmError', async () => {
  await assert.rejects(
    () => chatCompletions({ base: 'not-a-url', model: 'm' }, { messages: [] }),
    LlmError,
  );
});

test('chatCompletions + selectWithLlm：完整链路', async () => {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const reqBody = JSON.parse(body);
      assert.equal(reqBody.model, 'test-model');
      assert.match(reqBody.messages[0].content, /不可信/);
      assert.ok(reqBody.messages[1].content.includes('文章1'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: '```json\n{"picks":[{"index":1,"reason":"重要","summary":"好文"}]}\n```',
          },
        }],
      }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const r = await selectWithLlm(CANDS, {
      llmMode: 'http', llmBase: `http://127.0.0.1:${port}`,
      llmModel: 'test-model',
      llmKey: 'sk-test',
      pickCount: 5,
    });
    assert.equal(r.length, 1);
    assert.equal(r[0].link, 'https://a/2');
    assert.equal(r[0].reason, '重要');
    assert.equal(r[0].summary, '好文');
  } finally {
    server.close();
  }
});

test('selectWithLlm：过滤无效 index', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            picks: [
              { index: -1, reason: 'x' },
              { index: 99, reason: 'x' },
              { index: 'a', reason: 'x' },
              { index: 0, reason: 'valid', summary: 'ok' },
            ],
          }),
        },
      }],
    }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const r = await selectWithLlm(CANDS, {
      llmMode: 'http', llmBase: `http://127.0.0.1:${port}`,
      llmModel: 'm',
      pickCount: 5,
    });
    assert.equal(r.length, 1);
    assert.equal(r[0].reason, 'valid');
  } finally {
    server.close();
  }
});

test('selectWithLlm：HTTP 非 2xx 抛错', async () => {
  const server = createServer((req, res) => {
    res.writeHead(500);
    res.end('boom');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    await assert.rejects(
      () => selectWithLlm(CANDS, { llmMode: 'http', llmBase: `http://127.0.0.1:${port}`, llmModel: 'm', pickCount: 1 }),
      LlmError,
    );
  } finally {
    server.close();
  }
});

test('selectWithLlm：空 picks 抛错', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '{"picks":[]}' } }] }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    await assert.rejects(
      () => selectWithLlm(CANDS, { llmMode: 'http', llmBase: `http://127.0.0.1:${port}`, llmModel: 'm', pickCount: 1 }),
      LlmError,
    );
  } finally {
    server.close();
  }
});

test('selectWithLlm：LLM 无 choices 抛错', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200);
    res.end(JSON.stringify({ error: 'something' }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    await assert.rejects(
      () => selectWithLlm(CANDS, { llmMode: 'http', llmBase: `http://127.0.0.1:${port}`, llmModel: 'm', pickCount: 1 }),
      LlmError,
    );
  } finally {
    server.close();
  }
});

test('chatCompletions：非 JSON 响应抛 LlmError', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('this is not json');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    await assert.rejects(
      () => chatCompletions(
        { base: `http://127.0.0.1:${port}`, model: 'm' },
        { messages: [{ role: 'user', content: 'x' }] },
      ),
      (e) => e instanceof LlmError && /非 JSON/.test(e.message),
    );
  } finally {
    server.close();
  }
});

test('selectWithLlm：受 pickCount 限制', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200);
    res.end(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            picks: [
              { index: 0, reason: 'r0', summary: 's0' },
              { index: 1, reason: 'r1', summary: 's1' },
              { index: 2, reason: 'r2', summary: 's2' },
            ],
          }),
        },
      }],
    }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const r = await selectWithLlm(CANDS, {
      llmMode: 'http', llmBase: `http://127.0.0.1:${port}`,
      llmModel: 'm',
      pickCount: 2,
    });
    assert.equal(r.length, 2);
    assert.equal(r[0].link, 'https://a/1');
    assert.equal(r[1].link, 'https://a/2');
  } finally {
    server.close();
  }
});
