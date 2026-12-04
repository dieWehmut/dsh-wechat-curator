/**
 * 测试 CLI 入口（lib/index.mjs 作为脚本执行）。
 * 用 spawn 起子进程验证退出码契约 0/1/2/3。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const CLI = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../lib/index.mjs');

const SAMPLE_XML = `<?xml version="1.0"?>
<rss><channel>
<item><title>T1</title><link>https://x/1</link><description>d1</description></item>
</channel></rss>`;

/**
 * 跑 CLI，返回退出码与 stdout/stderr。
 * @param {string[]} args
 * @param {Record<string,string>} env
 * @returns {Promise<{code:number, stdout:string, stderr:string}>}
 */
function runCli(args, env) {
  return new Promise((res) => {
    const p = spawn(process.execPath, [CLI, ...args], {
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('WECHAT_'))), ...env },
    });
    let stdout = '', stderr = '';
    p.stdout.on('data', (c) => (stdout += c));
    p.stderr.on('data', (c) => (stderr += c));
    p.on('close', (code) => res({ code, stdout, stderr }));
  });
}

test('CLI --dry-run --no-llm --pick 1 退出码 0', async () => {
  const rss = createServer((req, res) => { res.writeHead(200); res.end(SAMPLE_XML); });
  await new Promise((r) => rss.listen(0, '127.0.0.1', r));
  const port = rss.address().port;
  const dir = mkdtempSync(join(tmpdir(), 'wd-cli-'));
  try {
    const r = await runCli(['--dry-run', '--no-llm', '--pick', '1'], {
      WECHAT_RSS_BASE: `http://127.0.0.1:${port}`,
      WECHAT_FEEDS: '机器之心',
      WECHAT_STATE: join(dir, 's.json'),
    });
    assert.equal(r.code, 0, `stderr: ${r.stderr}`);
    assert.ok(r.stdout.includes('DRY RUN'));
    assert.ok(r.stdout.includes('T1'));
  } finally {
    rss.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI 配置错误退出码 2', async () => {
  const r = await runCli(['--dry-run'], {
    WECHAT_FEEDS: '不存在的公众号名',
    WECHAT_RSS_BASE: 'http://127.0.0.1:1', // 不会真正调用，配置阶段就失败
  });
  assert.equal(r.code, 2);
});
