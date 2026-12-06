import { PublishError } from './errors.mjs';
import { postJson } from './http.mjs';
import { publishPdf } from './pdf-delivery.mjs';
import { todayKey } from './state.mjs';

const ACTIONS = new Set(['get_login_info', 'send_group_forward_msg', 'send_forward_msg', 'upload_group_file', 'upload_private_file']);

export async function onebotPost(conn, action, payload) {
  if (!ACTIONS.has(action)) throw new PublishError('不支持的 OneBot action');
  if (action !== 'get_login_info' && conn.sendEnabled !== true) throw new PublishError('OneBot 发送未启用');
  const base = String(conn.baseUrl ?? '').replace(/\/$/, '');
  if (/[?#]/.test(base)) throw new PublishError('非法 OneBot base');
  return postJson(`${base}/${action}`, {
    token: conn.token, payload, timeoutMs: conn.timeoutMs ?? 15000, maxBytes: 64 * 1024,
    signal: conn.signal, ErrorType: PublishError, label: 'OneBot',
  });
}

export function splitByLimit(text, limit) {
  if (!limit || text.length <= limit) return [text];
  const chunks = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < limit * 0.5) cut = limit;
    const code = rest.charCodeAt(cut - 1);
    if (cut > 1 && code >= 0xd800 && code <= 0xdbff) cut--;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, '');
  }
  if (rest.trim()) chunks.push(rest);
  return chunks;
}

export function renderItem(item, rank) {
  const lines = [`${rank}. 《${item.title}》`, `来源：${item.source}`, item.link];
  if (item.reason) lines.push(`\n推荐理由：${item.reason}`);
  if (item.summary) lines.push(`\n内容摘要：${item.summary}`);
  return lines.join('\n');
}

/** QQ text segments, not CQ strings: titles and model text cannot produce @ or other segments. */
export function buildForwardNodes(items, { nodeName, nodeUin, nodeCharLimit, date = todayKey() }) {
  const node = (text) => ({ type: 'node', data: {
    name: nodeName, uin: nodeUin, content: [{ type: 'text', data: { text } }],
  } });
  const nodes = [node(`📰 今日公众号精选（${items.length} 篇）\n${date}`)];
  const grouped = new Map();
  items.forEach((item, index) => {
    const group = grouped.get(item.source) ?? [];
    group.push(renderItem(item, index + 1));
    grouped.set(item.source, group);
  });
  for (const group of grouped.values()) {
    for (const item of group) for (const chunk of splitByLimit(item, nodeCharLimit)) nodes.push(node(chunk));
  }
  return nodes;
}

/**
 * 与共享包 dsh-digest-delivery 的 parseResponse 严格契约对齐：
 * 只有 status 为 ok、retcode 为安全整数 0、且 data 存在且非 null 才算确认成功。
 * async（未确认）、data 缺失或为 null、retcode 非整数都视为未确认，不会写去重状态。
 */
function succeeds(response) {
  if (response === null || typeof response !== 'object' || Array.isArray(response)) return false;
  if (!Object.hasOwn(response, 'retcode') || !Number.isSafeInteger(response.retcode)) return false;
  if (response.retcode !== 0) return false;
  if (Object.hasOwn(response, 'status') && response.status !== 'ok') return false;
  if (!Object.hasOwn(response, 'data') || response.data === null || response.data === undefined) return false;
  return true;
}

export async function getLoginUin(conn) {
  const info = await onebotPost(conn, 'get_login_info', {});
  const userId = info?.data?.user_id;
  const uin = typeof userId === 'string' || Number.isSafeInteger(userId) ? String(userId) : '';
  if (!succeeds(info) || !/^[1-9]\d{0,19}$/.test(uin)) throw new PublishError('取不到机器人 QQ 号');
  return uin;
}

/** Only fall back for an explicit unsupported action; ambiguous errors may follow successful sends. */
export async function publish(items, cfg) {
  if (cfg.sendEnabled !== true) throw new PublishError('OneBot 发送未启用');
  if (!Array.isArray(items) || !items.length || items.length > 12) throw new PublishError('推送文章数量须在 1–12 篇之间');
  if (!Number.isSafeInteger(cfg.groupId) || cfg.groupId <= 0) throw new PublishError('OneBot 群号无效');
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new PublishError('OneBot 推送超时，未重试')), cfg.httpTimeoutMs ?? 15000);
  const signal = cfg.signal ? AbortSignal.any([cfg.signal, deadline.signal]) : deadline.signal;
  const conn = {
    baseUrl: cfg.onebotUrl, timeoutMs: cfg.httpTimeoutMs, token: cfg.onebotToken,
    sendEnabled: true, signal,
  };
  try {
    if (cfg.delivery?.mode === 'pdf') {
      await getLoginUin(conn);
      return await publishPdf(items, cfg);
    }
    const uin = await getLoginUin(conn);
    const nodes = buildForwardNodes(items, {
      nodeName: cfg.nodeName, nodeUin: uin, nodeCharLimit: cfg.nodeCharLimit, date: cfg.date,
    });
    if (nodes.length > 100) throw new PublishError('合并转发节点超限，请提高 nodeCharLimit 或减少文章数');
    const payload = { group_id: cfg.groupId, messages: nodes };
    let response;
    let usedFallback = false;
    try {
      response = await onebotPost(conn, 'send_group_forward_msg', payload);
      usedFallback = response?.status === 'failed' && response.retcode === 1404;
    } catch (error) {
      if (!(error instanceof PublishError) || ![404, 405].includes(error.details?.status)) throw error;
      usedFallback = true;
    }
    if (usedFallback) response = await onebotPost(conn, 'send_forward_msg', payload);
    if (!succeeds(response)) throw new PublishError('OneBot 未确认推送成功（未自动重试）');
    return { nodes, response, usedFallback };
  } finally {
    clearTimeout(timer);
  }
}
