/**
 * @module errors
 * 统一错误定义。所有内部错误都带 `code` 字段便于日志/测试断言。
 */

/** 基础错误：带业务 code 与可选 cause */
export class WechatDigestError extends Error {
  /**
   * @param {string} code 业务错误码（大写下划线）
   * @param {string} message 人类可读消息
   * @param {{cause?: unknown, details?: Record<string, unknown>}} [opts]
   */
  constructor(code, message, opts = {}) {
    super(message);
    this.name = this.constructor.name;
    /** @type {string} */
    this.code = code;
    if (opts.cause !== undefined) this.cause = opts.cause;
    if (opts.details) this.details = opts.details;
  }
}

/** 配置错误（缺失、非法值） */
export class ConfigError extends WechatDigestError {
  constructor(message, opts) { super('CONFIG_ERROR', message, opts); }
}

/** RSS 抓取/解析错误 */
export class FetchError extends WechatDigestError {
  constructor(message, opts) { super('FETCH_ERROR', message, opts); }
}

/** LLM 调用或解析失败 */
export class LlmError extends WechatDigestError {
  constructor(message, opts) { super('LLM_ERROR', message, opts); }
}

/** OneBot 推送失败 */
export class PublishError extends WechatDigestError {
  constructor(message, opts) { super('PUBLISH_ERROR', message, opts); }
}

/** 状态文件读写失败 */
export class StateError extends WechatDigestError {
  constructor(message, opts) { super('STATE_ERROR', message, opts); }
}
