/**
 * @module fetcher
 * RSS 抓取与解析：Wechat2RSS 标准 RSS 2.0。
 * 仅依赖 node:http/https，无外部 XML 库——用正则提取 `<item>` 块即可。
 *
 * @typedef {Object} RawArticle
 * @property {string} source 来源公众号名
 * @property {string} title 标题（已去 HTML）
 * @property {string} link 文章永久链接
 * @property {string} pubDate 原始 pubDate 字符串
 * @property {string} text 正文纯文本（已截断）
 */

import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { FetchError } from './errors.mjs';

/**
 * 通用 HTTP GET（带超时与重定向跟随）。
 * @param {string} url
 * @param {{headers?: Record<string,string>, timeoutMs?: number, maxRedirects?: number}} [opts]
 * @returns {Promise<{status:number, body:string, finalUrl:string}>}
 */
export function httpGet(url, opts = {}) {
  const headers = { 'User-Agent': 'Mozilla/5.0 (wechat-digest)', ...(opts.headers || {}) };
  const timeoutMs = opts.timeoutMs ?? 15000;
  const maxRedirects = opts.maxRedirects ?? 3;

  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (e) {
      reject(new FetchError(`非法 URL：${url}`, { cause: e }));
      return;
    }
    const isHttps = parsed.protocol === 'https:';
    const req = (isHttps ? httpsRequest : httpRequest)(
      {
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'GET',
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 0;
        // 处理重定向
        if (status >= 301 && status <= 308 && res.headers.location && maxRedirects > 0) {
          const next = new URL(res.headers.location, url).toString();
          resolve(httpGet(next, { headers, timeoutMs, maxRedirects: maxRedirects - 1 }));
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status, body, finalUrl: url }));
      },
    );
    req.on('timeout', () => req.destroy(new FetchError(`请求超时：${url}`)));
    req.on('error', (e) => reject(e instanceof FetchError ? e : new FetchError(`HTTP 错误：${e.message}`, { cause: e })));
    req.end();
  });
}

/**
 * 解码 XML/HTML 实体（基础常用集）。
 * @param {string} s
 * @returns {string}
 */
export function decodeEntities(s) {
  return String(s ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
      const code = parseInt(h, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/g, '&'); // 必须最后
}

/**
 * 去除 HTML 标签，保留可读纯文本。
 * @param {string} html
 * @returns {string}
 */
export function stripHtml(html) {
  return decodeEntities(
    String(html ?? '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 解包 CDATA。
 * @param {string} s
 * @returns {string}
 */
export function unwrapCdata(s) {
  const m = String(s ?? '').match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  return m ? m[1] : String(s ?? '');
}

/**
 * 解析单条 RSS XML 为文章数组。
 * @param {string} xml RSS 2.0 XML 文本
 * @param {string} sourceName 来源名（写入 article.source）
 * @param {{textSliceLen?: number}} [opts]
 * @returns {RawArticle[]}
 * @throws {FetchError} XML 不含任何 item 时抛出（可选；当前实现返回空数组）
 */
export function parseFeed(xml, sourceName, opts = {}) {
  const textSliceLen = opts.textSliceLen ?? 6000;
  /** @type {RawArticle[]} */
  const items = [];
  const blocks = String(xml || '').match(/<item>[\s\S]*?<\/item>/g) || [];
  for (const blk of blocks) {
    const pick = (tag) => {
      const m = blk.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`));
      return m ? unwrapCdata(m[1]).trim() : '';
    };
    const link = decodeEntities(pick('link'));
    if (!link) continue;
    const content = pick('content:encoded') || pick('description');
    items.push({
      source: sourceName,
      title: stripHtml(pick('title')),
      link,
      pubDate: pick('pubDate'),
      text: stripHtml(content).slice(0, textSliceLen),
    });
  }
  return items;
}

/**
 * 抓取单个 feed 并解析。
 * @param {{name:string, id:string}} feed
 * @param {{rssBase:string, httpTimeoutMs?:number, textSliceLen?:number, headers?:Record<string,string>}} opts
 * @returns {Promise<RawArticle[]>}
 * @throws {FetchError}
 */
export async function fetchFeed(feed, opts) {
  const url = `${opts.rssBase.replace(/\/$/, '')}/${feed.id}.xml`;
  const { status, body } = await httpGet(url, {
    timeoutMs: opts.httpTimeoutMs,
    headers: opts.headers,
  });
  if (status !== 200) {
    throw new FetchError(`${feed.name} HTTP ${status}`, { details: { url, status } });
  }
  return parseFeed(body, feed.name, { textSliceLen: opts.textSliceLen });
}

/**
 * 并发抓取多个 feed，单源失败不影响整体。
 * @param {Array<{name:string,id:string}>} feeds
 * @param {{rssBase:string, httpTimeoutMs?:number, textSliceLen?:number, headers?:Record<string,string>, onError?:(feed:unknown, err:Error)=>void}} opts
 * @returns {Promise<{articles: RawArticle[], failures: Array<{feed:unknown, error:Error}>}>}
 */
export async function fetchAll(feeds, opts) {
  /** @type {RawArticle[]} */
  const articles = [];
  /** @type {Array<{feed:unknown, error:Error}>} */
  const failures = [];

  const results = await Promise.allSettled(feeds.map((f) => fetchFeed(f, opts)));
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (r.status === 'fulfilled') {
      articles.push(...r.value);
    } else {
      const error = r.reason instanceof Error ? r.reason : new Error(String(r.reason));
      failures.push({ feed: feeds[i], error });
      if (opts.onError) {
        try { opts.onError(feeds[i], error); } catch { /* 忽略 logger 异常 */ }
      }
    }
  }
  return { articles, failures };
}
