/**
 * @module publisher
 * QQ 推送：通过 OneBot HTTP API 发送合并转发消息。
 * 包含渲染、节点拆分、send_group_forward_msg / send_forward_msg 兜底。
 */

import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { PublishError } from './errors.mjs';
import { todayKey } from './state.mjs';

/**
 * @typedef {import('./selector.mjs').PickedArticle} PickedArticle
 *
 * @typedef {Object} ForwardNode
 * @property {'node'} type
 * @property {{name:string, uin:string, content:string}} data
 */

/**
 * 通用 OneBot POST。
 * @param {{baseUrl: string, timeoutMs?: number, token?: string}} conn
 * @param {string} action 例如 send_group_forward_msg
 * @param {Record<string, unknown>} payload
 * @returns {Promise<any>}
 * @throws {PublishError}
 */
export function onebotPost(conn, action, payload) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(`${conn.baseUrl.replace(/\/$/, '')}/${action}`);
    } catch (e) {
      reject(new PublishError(`非法 OneBot URL：${conn.baseUrl}`, { cause: e }));
      return;
    }
    const data = Buffer.from(JSON.stringify(payload ?? {}));
    const isHttps = u.protocol === 'https:';
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': data.length,
    };
    if (conn.token) headers.Authorization = `Bearer ${conn.token}`;

    const req = (isHttps ? httpsRequest : httpRequest)(
      {
        hostname: u.hostname,
        port: u.port || (isHttps ? 443 : 80),
        path: u.pathname + u.search,
        method: 'POST',
        headers,
        timeout: conn.timeoutMs ?? 15000,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch {
            reject(new PublishError(`OneBot 非 JSON：${body.slice(0, 200)}`));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new PublishError('OneBot 请求超时')));
    req.on('error', (e) => reject(e instanceof PublishError ? e : new PublishError(`OneBot 网络错误：${e.message}`, { cause: e })));
    req.write(data);
    req.end();
  });
}

/**
 * 按字符上限切分长文本（优先在换行处断开）。
 * @param {string} text
 * @param {number} limit
 * @returns {string[]}
 */
export function splitByLimit(text, limit) {
  if (!limit || text.length <= limit) return [text];
  /** @type {string[]} */
  const out = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < limit * 0.5) cut = limit;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, '');
  }
  if (rest.trim()) out.push(rest);
  return out;
}

/**
 * 渲染单篇文章为 QQ 文本。
 * @param {PickedArticle} it
 * @param {number} rank 1-based 排名
 * @returns {string}
 */
export function renderItem(it, rank) {
  /** @type {string[]} */
  const lines = [];
  lines.push(`${rank}. 《${it.title}》`);
  lines.push(`来源：${it.source}`);
  lines.push(it.link);
  if (it.reason) lines.push(`\n推荐理由：${it.reason}`);
  if (it.summary) lines.push(`\n内容摘要：${it.summary}`);
  return lines.join('\n');
}

/**
 * 构造合并转发节点列表。
 * @param {PickedArticle[]} items
 * @param {{nodeName: string, nodeUin: string, nodeCharLimit: number, date?: string}} opts
 * @returns {ForwardNode[]}
 */
export function buildForwardNodes(items, opts) {
  /** @type {ForwardNode[]} */
  const nodes = [];
  const head = `📰 今日公众号精选（${items.length} 篇）\n${opts.date ?? todayKey()}`;
  nodes.push({ type: 'node', data: { name: opts.nodeName, uin: opts.nodeUin, content: head } });
  items.forEach((it, i) => {
    for (const chunk of splitByLimit(renderItem(it, i + 1), opts.nodeCharLimit)) {
      nodes.push({ type: 'node', data: { name: opts.nodeName, uin: opts.nodeUin, content: chunk } });
    }
  });
  return nodes;
}

/**
 * 取当前登录机器人 QQ 号。
 * @param {{baseUrl: string, timeoutMs?: number, token?: string}} conn
 * @returns {Promise<string>}
 * @throws {PublishError}
 */
export async function getLoginUin(conn) {
  const info = await onebotPost(conn, 'get_login_info', {});
  const uin = String(info?.data?.user_id || '');
  if (!uin) throw new PublishError('取不到机器人 QQ 号');
  return uin;
}

/**
 * 推送主入口：先 send_group_forward_msg，失败兜底 send_forward_msg。
 * @param {PickedArticle[]} items
 * @param {{onebotUrl: string, groupId: number, nodeName: string, nodeCharLimit: number, httpTimeoutMs?: number, onebotToken?: string, date?: string}} cfg
 * @returns {Promise<{nodes: ForwardNode[], response: any, usedFallback: boolean}>}
 * @throws {PublishError}
 */
export async function publish(items, cfg) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new PublishError('推送内容为空');
  }
  const conn = { baseUrl: cfg.onebotUrl, timeoutMs: cfg.httpTimeoutMs, token: cfg.onebotToken };
  const uin = await getLoginUin(conn);
  const nodes = buildForwardNodes(items, {
    nodeName: cfg.nodeName,
    nodeUin: uin,
    nodeCharLimit: cfg.nodeCharLimit,
    date: cfg.date,
  });

  let resp = await onebotPost(conn, 'send_group_forward_msg', {
    group_id: cfg.groupId,
    messages: nodes,
  });
  let usedFallback = false;
  if (!resp || resp.status !== 'ok') {
    usedFallback = true;
    resp = await onebotPost(conn, 'send_forward_msg', {
      group_id: cfg.groupId,
      messages: nodes,
    });
  }
  if (!resp || resp.status !== 'ok' || (resp.retcode !== undefined && resp.retcode !== 0)) {
    throw new PublishError(`推送失败：${JSON.stringify(resp).slice(0, 300)}`, { details: { resp } });
  }
  return { nodes, response: resp, usedFallback };
}
