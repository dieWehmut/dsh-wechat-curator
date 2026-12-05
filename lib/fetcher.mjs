import { SaxesParser } from 'saxes';
import { FetchError } from './errors.mjs';
import { requestText } from './http.mjs';
import { cutText, oneLine } from './text.mjs';

// 大型公众号 feed 可达 2.3MB；4MiB 容纳完整内容，同时限制内存与解析输入。
const RSS_BYTES = 4 * 1024 * 1024;
const MAX_ITEMS_PER_FEED = 100;
const MAX_XML_DEPTH = 64;
const ARTICLE_FIELDS = new Set(['title', 'link', 'pubDate', 'content:encoded', 'description']);

/** RSS GET: bounded, same-origin redirects only, no automatic decompression. */
export async function httpGet(url, opts = {}) {
  try {
    return await requestText(url, {
      method: 'GET', headers: { 'User-Agent': 'wechat-digest/0.1', ...opts.headers },
      timeoutMs: opts.timeoutMs ?? 15000, maxRedirects: opts.maxRedirects ?? 3,
      maxBytes: opts.maxBytes ?? RSS_BYTES, signal: opts.signal,
    });
  } catch (error) {
    if (opts.signal?.aborted) throw opts.signal.reason;
    throw new FetchError('RSS 请求失败（连接、超时或响应限制）', { cause: error });
  }
}

const HTML_ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', amp: '&' };

export function decodeEntities(value) {
  return String(value ?? '').replace(/&(lt|gt|quot|apos|nbsp|amp|#\d{1,8}|#x[\da-fA-F]{1,8});/g, (_, key) => {
    if (key[0] !== '#') return HTML_ENTITIES[key];
    const code = key[1] === 'x' ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
  });
}

/** Text extraction only: no DOM, JS, remote includes or embedded resource loading. */
export function stripHtml(value) {
  const html = String(value ?? '');
  const parts = [];
  let cursor = 0;
  let ignored = '';
  for (const match of html.matchAll(/<[^<>]{0,1024}>/g)) {
    if (!ignored) parts.push(html.slice(cursor, match.index));
    cursor = match.index + match[0].length;
    const tag = /^<(\/?)([a-z][\w:-]*)\b/i.exec(match[0]);
    const name = tag?.[2].toLowerCase();
    if (ignored) {
      if (name === ignored && tag[1]) ignored = '';
    } else if ((name === 'script' || name === 'style') && !tag[1]) {
      ignored = name;
    } else if (name === 'br' || (tag?.[1] && /^(p|div|h[1-6]|li|tr)$/.test(name))) {
      parts.push('\n');
    }
  }
  if (!ignored) parts.push(html.slice(cursor));
  return decodeEntities(parts.join('')).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

export function unwrapCdata(value) {
  const text = String(value ?? '');
  return /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(text)?.[1] ?? text;
}

function articleLink(value) {
  const link = value.trim();
  if (!/^https?:\/\//i.test(link) || link.length > 768 || /[\s\p{Cc}\p{Bidi_Control}]/u.test(link)) return '';
  try {
    const url = new URL(link);
    if (url.username || url.password) return '';
    url.hash = '';
    return url.href.length <= 768 ? url.href : '';
  } catch {
    return '';
  }
}

/** Parse RSS 2.0 without DTDs or external entities. Do not dereference article links. */
export function parseFeed(xml, sourceName, { textSliceLen = 6000 } = {}) {
  if (!xml || !String(xml).trim()) return [];
  if (Buffer.byteLength(xml) > RSS_BYTES) throw new FetchError('RSS 超出字节上限');
  const items = [];
  const parser = new SaxesParser({ xmlns: false });
  let depth = 0;
  let inChannel = false;
  let item;
  let captured;
  const append = (text) => { if (captured) item[captured] += text; };
  parser.on('doctype', () => { throw new FetchError('RSS 不允许 DTD'); });
  parser.on('error', () => { throw new FetchError('RSS XML 格式错误'); });
  parser.on('opentag', ({ name }) => {
    depth++;
    if (depth > MAX_XML_DEPTH) throw new FetchError('RSS XML 嵌套过深');
    if (depth === 1 && name !== 'rss') throw new FetchError('响应不是 RSS 2.0');
    if (depth === 2 && name === 'channel') inChannel = true;
    if (depth === 3 && name === 'item' && inChannel && items.length < MAX_ITEMS_PER_FEED) item = Object.create(null);
    if (!item) return;
    if (depth === 4 && ARTICLE_FIELDS.has(name) && item[name] === undefined) {
      captured = name;
      item[name] = '';
    } else if (depth > 4) {
      append(`<${name}>`);
    }
  });
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', ({ name }) => {
    if (depth > 4) append(`</${name}>`);
    if (depth === 4) captured = undefined;
    if (depth === 3 && item) {
      const link = articleLink(item.link ?? '');
      const title = oneLine(stripHtml(item.title), 200);
      if (link && title) {
        items.push({
          source: sourceName, title, link, pubDate: oneLine(item.pubDate, 100),
          text: cutText(stripHtml(item['content:encoded'] || item.description).toWellFormed(), textSliceLen),
        });
      }
      item = undefined;
    }
    if (depth === 2) inChannel = false;
    depth--;
  });
  parser.write(xml).close();
  return items;
}

export async function fetchFeed(feed, opts) {
  const url = `${opts.rssBase.replace(/\/$/, '')}/${encodeURIComponent(feed.id)}.xml`;
  const { status, body } = await httpGet(url, { timeoutMs: opts.httpTimeoutMs, headers: opts.headers, signal: opts.signal });
  if (status !== 200) throw new FetchError(`RSS HTTP ${status}`);
  return parseFeed(body, feed.name, { textSliceLen: opts.textSliceLen });
}

/** Single-source failure is isolated; a cancellation cancels the entire run. */
export async function fetchAll(feeds, opts) {
  const results = await Promise.allSettled(feeds.map((feed) => fetchFeed(feed, opts)));
  opts.signal?.throwIfAborted();
  const articles = [];
  const failures = [];
  const sources = results.map((result, index) => {
    const feed = feeds[index];
    if (result.status === 'fulfilled') {
      articles.push(...result.value);
      return { source: feed.name, status: 'ok', fetched: result.value.length };
    }
    const error = result.reason instanceof Error ? result.reason : new FetchError('RSS 请求失败');
    failures.push({ feed, error });
    try { opts.onError?.(feed, error); } catch { /* logger 非关键 */ }
    return { source: feed.name, status: 'failed', fetched: 0 };
  });
  return { articles, failures, sources };
}
