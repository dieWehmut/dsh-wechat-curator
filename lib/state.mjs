/**
 * @module state
 * 去重状态管理：以 link 作为去重键，按"天"重置。
 * 状态文件是 JSON：{ date, sent: string[], lastSentAt }。
 * 写入采用"临时文件 + rename"，避免崩溃时损坏主状态。
 *
 * @typedef {Object} DigestState
 * @property {string} date YYYY-MM-DD，跨天时 sent 被清空
 * @property {string[]} sent 已推送的文章 link 列表
 * @property {string|null} lastSentAt 上次推送成功的时间戳（ISO 8601）
 */

import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { StateError } from './errors.mjs';

/**
 * 返回当前日期的 YYYY-MM-DD。
 * @param {Date} [d]
 * @returns {string}
 */
export function todayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 创建一份空状态。
 * @param {string} [date]
 * @returns {DigestState}
 */
export function emptyState(date = todayKey()) {
  return { date, sent: [], lastSentAt: null };
}

/**
 * 读取并校验状态。文件不存在/损坏时返回空状态。
 * @param {string} file
 * @param {{strict?: boolean}} [opts] strict=true 时损坏会抛 StateError
 * @returns {DigestState}
 * @throws {StateError} strict 模式下读取或解析失败
 */
export function readState(file, opts = {}) {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (opts.strict && (!/^\d{4}-\d{2}-\d{2}$/.test(raw?.date ?? '') || typeof raw?.date !== 'string'
      || !Array.isArray(raw.sent) || raw.sent.some((link) => typeof link !== 'string' || !link)
      || (raw.lastSentAt != null && typeof raw.lastSentAt !== 'string'))) {
      throw new TypeError('状态结构无效');
    }
    return {
      date: typeof raw?.date === 'string' ? raw.date : '',
      sent: Array.isArray(raw?.sent) ? raw.sent.filter((s) => typeof s === 'string') : [],
      lastSentAt: typeof raw?.lastSentAt === 'string' ? raw.lastSentAt : null,
    };
  } catch (e) {
    if (e.code === 'ENOENT') return emptyState();
    if (opts.strict) {
      throw new StateError(`读取状态失败：${file}`, { cause: e });
    }
    return emptyState();
  }
}

/**
 * 写入状态（原子替换）。
 * @param {string} file
 * @param {DigestState} state
 * @throws {StateError}
 */
export function writeState(file, state) {
  try {
    const dir = dirname(file);
    if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);
    writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    renameSync(tmp, file);
  } catch (e) {
    throw new StateError(`写入状态失败：${file}`, { cause: e });
  }
}

/**
 * 跨天时重置 sent。
 * @param {DigestState} state
 * @param {string} [day]
 * @returns {DigestState} 新对象（不修改入参）
 */
export function rollover(state, day = todayKey()) {
  if (state.date === day) return { ...state, sent: [...state.sent] };
  return { date: day, sent: [], lastSentAt: state.lastSentAt ?? null };
}

/**
 * 过滤掉本轮内重复 + 历史上已推送过的文章。
 * @template {{link:string}} T
 * @param {T[]} items
 * @param {DigestState} state
 * @param {{force?: boolean}} [opts]
 * @returns {T[]}
 */
export function filterFresh(items, state, opts = {}) {
  const sent = new Set(state.sent);
  const seen = new Set();
  return items.filter((it) => {
    if (!it || typeof it.link !== 'string' || !it.link) return false;
    if (seen.has(it.link)) return false;
    seen.add(it.link);
    return opts.force ? true : !sent.has(it.link);
  });
}

/**
 * 把新推送的 link 合并进 state（去重 + 更新时间戳）。
 * @param {DigestState} state
 * @param {Array<{link:string}>} pushed
 * @param {{now?: Date}} [opts]
 * @returns {DigestState}
 */
export function markSent(state, pushed, opts = {}) {
  const now = (opts.now ?? new Date()).toISOString();
  const links = pushed.map((p) => p.link).filter((l) => typeof l === 'string' && l);
  return {
    date: state.date,
    sent: [...new Set([...state.sent, ...links])],
    lastSentAt: now,
  };
}
