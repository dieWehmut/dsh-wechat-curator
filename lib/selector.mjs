/**
 * @module selector
 * LLM 精选逻辑：构造 prompt → 调用 OpenAI 兼容接口 → 解析返回 JSON → 映射回文章。
 * 提供 {@link selectWithLlm} 主入口；LLM 失败由调用方决定是否降级。
 */

import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { LlmError } from './errors.mjs';

/**
 * @typedef {import('./fetcher.mjs').RawArticle} RawArticle
 * @typedef {RawArticle & {reason: string, summary: string}} PickedArticle
 */

/**
 * 构造 LLM prompt。
 * @param {RawArticle[]} candidates
 * @param {{pickCount: number, promptSliceLen?: number}} opts
 * @returns {string}
 */
export function buildPrompt(candidates, opts) {
  const sliceLen = opts.promptSliceLen ?? 1500;
  const list = candidates
    .map((c, i) =>
      `【${i}】来源：${c.source}\n标题：${c.title}\n正文节选：${c.text.slice(0, sliceLen)}`,
    )
    .join('\n\n');
  return `你是科技媒体编辑。下面是今天几个 AI 公众号的新文章，请你从中挑出最值得读的 ${opts.pickCount} 篇（按价值从高到低排序），并为每篇写摘要。

挑选标准：信息密度高、有具体数据或结论、对 AI 从业者/爱好者有实际价值。避开纯会议宣传、软文、课程广告。

${list}

严格只输出 JSON，不要任何额外文字，格式：
{"picks":[{"index":0,"reason":"为什么选它（一句话，40字内）","summary":"内容摘要（100-150字，讲清文章核心论点、关键数据、结论）"}]}`;
}

/**
 * 从 LLM 自由文本中提取首个 JSON 对象。
 * @param {string} s
 * @returns {unknown}
 * @throws {LlmError}
 */
export function extractJson(s) {
  const cleaned = String(s || '').replace(/```json/gi, '').replace(/```/g, '').trim();
  const a = cleaned.indexOf('{');
  const b = cleaned.lastIndexOf('}');
  if (a < 0 || b < 0 || b <= a) throw new LlmError('LLM 输出里找不到 JSON');
  try {
    return JSON.parse(cleaned.slice(a, b + 1));
  } catch (e) {
    throw new LlmError(`JSON 解析失败：${e.message}`, { cause: e });
  }
}

/**
 * 调用 OpenAI 兼容 /chat/completions。
 * @param {{base: string, key?: string, model: string, timeoutMs?: number}} conn
 * @param {{messages: Array<{role:string, content:string}>, temperature?: number}} payload
 * @returns {Promise<unknown>} 原始响应 JSON
 * @throws {LlmError}
 */
export function chatCompletions(conn, payload) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(`${conn.base.replace(/\/$/, '')}/chat/completions`);
    } catch (e) {
      reject(new LlmError(`非法 LLM base：${conn.base}`, { cause: e }));
      return;
    }
    const body = Buffer.from(JSON.stringify({ model: conn.model, ...payload }));
    const isHttps = u.protocol === 'https:';
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': body.length,
    };
    if (conn.key) headers.Authorization = `Bearer ${conn.key}`;

    const req = (isHttps ? httpsRequest : httpRequest)(
      {
        hostname: u.hostname,
        port: u.port || (isHttps ? 443 : 80),
        path: u.pathname + u.search,
        method: 'POST',
        headers,
        timeout: conn.timeoutMs ?? 120000,
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          const status = res.statusCode || 0;
          if (status < 200 || status >= 300) {
            reject(new LlmError(`LLM HTTP ${status}：${raw.slice(0, 200)}`));
            return;
          }
          try {
            resolve(JSON.parse(raw));
          } catch {
            reject(new LlmError(`LLM 非 JSON：${raw.slice(0, 200)}`));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new LlmError('LLM 请求超时')));
    req.on('error', (e) => reject(e instanceof LlmError ? e : new LlmError(`LLM 网络错误：${e.message}`, { cause: e })));
    req.write(body);
    req.end();
  });
}

/**
 * 主入口：调用 LLM 并映射回文章对象。
 * @param {RawArticle[]} candidates
 * @param {{llmBase: string, llmModel: string, llmKey?: string, llmTimeoutMs?: number, pickCount: number, promptSliceLen?: number, temperature?: number}} cfg
 * @returns {Promise<PickedArticle[]>}
 * @throws {LlmError}
 */
export async function selectWithLlm(candidates, cfg) {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new LlmError('候选列表为空');
  }
  const prompt = buildPrompt(candidates, { pickCount: cfg.pickCount, promptSliceLen: cfg.promptSliceLen });
  const resp = await chatCompletions(
    { base: cfg.llmBase, key: cfg.llmKey, model: cfg.llmModel, timeoutMs: cfg.llmTimeoutMs },
    { messages: [{ role: 'user', content: prompt }], temperature: cfg.temperature ?? 0.3 },
  );
  const content = /** @type {any} */ (resp)?.choices?.[0]?.message?.content;
  if (!content) {
    throw new LlmError(`LLM 返回异常：${JSON.stringify(resp).slice(0, 200)}`);
  }
  const parsed = /** @type {any} */ (extractJson(content));
  const picks = Array.isArray(parsed?.picks) ? parsed.picks : [];
  /** @type {PickedArticle[]} */
  const out = [];
  for (const p of picks) {
    if (!p || !Number.isInteger(p.index)) continue;
    const base = candidates[p.index];
    if (!base) continue;
    out.push({
      ...base,
      reason: typeof p.reason === 'string' ? p.reason : '',
      summary: typeof p.summary === 'string' ? p.summary : '',
    });
    if (out.length >= cfg.pickCount) break;
  }
  if (out.length === 0) throw new LlmError('LLM 没选出任何有效文章');
  return out;
}

/**
 * 降级选择：不调 LLM，直接按原顺序取前 N。
 * @param {RawArticle[]} candidates
 * @param {{pickCount: number}} cfg
 * @returns {PickedArticle[]}
 */
export function fallbackPick(candidates, cfg) {
  return candidates.slice(0, cfg.pickCount).map((it) => ({ ...it, reason: '', summary: '' }));
}
