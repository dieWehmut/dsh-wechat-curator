import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

/** Deployment endpoints are trusted config, never derived from feed or model data. */
export function endpointUrl(value) {
  const url = new URL(value);
  const loopback = url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.username || url.password || !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback))) {
    throw new Error('不安全的端点地址');
  }
  return url;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

function requestOnce(url, { method, headers, body, maxBytes, signal, redirects }) {
  return new Promise((resolve, reject) => {
    const requester = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = requester(url, {
      method, signal, agent: false, headers: { 'Accept-Encoding': 'identity', ...headers },
    }, (res) => {
      const status = res.statusCode ?? 0;
      const location = REDIRECTS.has(status) ? res.headers.location : undefined;
      res.on('error', reject);
      if (status < 200 || status >= 300) {
        resolve({ status, location: redirects ? location : undefined, body: '' });
        res.destroy();
        return;
      }
      if ((res.headers['content-encoding'] ?? 'identity') !== 'identity' || Number(res.headers['content-length']) > maxBytes) {
        reject(new Error('响应编码不支持或超出字节上限'));
        res.destroy();
        return;
      }
      let bytes = 0;
      const parts = [];
      res.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          reject(new Error('响应超出字节上限'));
          res.destroy();
          return;
        }
        parts.push(chunk);
      });
      res.on('end', () => resolve({ status, body: Buffer.concat(parts, bytes).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

/** One total deadline (including redirects), no decompression, no automatic POST retries. */
export async function requestText(value, options) {
  const { timeoutMs, signal: parent, maxRedirects = 0, ...rest } = options;
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), timeoutMs);
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  try {
    let url = endpointUrl(value);
    for (let count = 0; ; count++) {
      signal.throwIfAborted();
      const response = await requestOnce(url, { ...rest, signal, redirects: maxRedirects > 0 });
      if (!response.location) return { ...response, finalUrl: url.href };
      if (count >= maxRedirects) throw new Error('重定向次数超限');
      const next = endpointUrl(new URL(response.location, url));
      if (next.origin !== url.origin) throw new Error('拒绝跨源重定向');
      url = next;
    }
  } catch (error) {
    if (parent?.aborted) throw parent.reason;
    if (controller.signal.aborted) throw new Error('请求超时');
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}

export async function postJson(url, { token, payload, maxBytes, timeoutMs, signal, ErrorType, label }) {
  let response;
  try {
    const body = Buffer.from(JSON.stringify(payload));
    response = await requestText(url, {
      method: 'POST', body, maxBytes, timeoutMs, signal,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': body.length,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    throw new ErrorType(`${label} 请求失败`, { cause: error });
  }
  if (response.status < 200 || response.status >= 300) {
    throw new ErrorType(`${label} HTTP ${response.status}`, { details: { status: response.status } });
  }
  try {
    return JSON.parse(response.body);
  } catch {
    throw new ErrorType(`${label} 返回非 JSON`);
  }
}
