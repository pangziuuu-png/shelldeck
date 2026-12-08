import http from 'node:http';
import https from 'node:https';
import type { Built } from './apiclient';

export interface HttpResult { status: number; statusText: string; headers: [string, string][]; body: Buffer }

/** Hard cap on what we keep in memory from one response. */
const MAX_BODY = 50 * 1024 * 1024;

/** Errors where retrying through SSH makes sense (couldn't reach the host at all). */
export function isNetworkError(e: any): boolean {
  return ['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'CONNECT_TIMEOUT'].includes(e?.code);
}

function friendly(e: any, host: string): Error {
  const m: Record<string, string> = {
    ECONNREFUSED: `${host} 拒绝连接（端口没开，或服务没启动）`,
    EHOSTUNREACH: `到 ${host} 的网络不通`,
    ENETUNREACH: `到 ${host} 的网络不通`,
    ETIMEDOUT: `连接 ${host} 超时`,
    CONNECT_TIMEOUT: `连接 ${host} 超时`,
    ENOTFOUND: `找不到域名 ${host}`,
    EAI_AGAIN: `域名 ${host} 解析失败`,
    ECONNRESET: `${host} 断开了连接`,
    DEPTH_ZERO_SELF_SIGNED_CERT: '对方是自签名证书。内网环境可以勾选「忽略证书错误」',
    SELF_SIGNED_CERT_IN_CHAIN: '证书链里有自签名证书。内网环境可以勾选「忽略证书错误」',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: '验证不了对方证书。内网环境可以勾选「忽略证书错误」',
    CERT_HAS_EXPIRED: '对方证书已过期',
    ERR_TLS_CERT_ALTNAME_INVALID: '证书上的域名和访问地址不一致。内网环境可以勾选「忽略证书错误」',
  };
  const err = new Error(m[e?.code] ?? e?.message ?? String(e)) as any;
  err.code = e?.code;
  return err;
}

/**
 * Send one HTTP(S) request. `dial` overrides where the TCP connection goes (an SSH tunnel's local
 * port) while the Host header and TLS SNI still use the real URL, so virtual hosts and HTTPS work.
 */
export function httpSend(b: Built, insecure: boolean, timeoutMs = 30000, dial?: { host: string; port: number }): Promise<HttpResult> {
  // Large uploads: once connected, give the server time to receive them (about 1 MB/s floor, up to
  // 10 minutes). The connect timeout stays as given, so auto-routing still detects "unreachable" fast.
  const connectMs = timeoutMs;
  const responseMs = b.body && b.body.length > 1048576 ? Math.max(30000, Math.min(600000, 30000 + (b.body.length / 1048576) * 1000)) : Math.max(timeoutMs, 30000);
  const u = new URL(b.url);
  const isHttps = u.protocol === 'https:';
  const lib = isHttps ? https : http;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const headers: Record<string, string | string[]> = {};
  for (const [k, v] of b.headers) {
    const prev = headers[k];
    headers[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
  }
  if (!Object.keys(headers).some((k) => k.toLowerCase() === 'host')) headers.Host = u.host;
  if (!Object.keys(headers).some((k) => k.toLowerCase() === 'user-agent')) headers['User-Agent'] = 'ShellDeck';
  if (b.body && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) headers['Content-Length'] = String(b.body.length);
  return new Promise((resolve, reject) => {
    let connected = false;
    const req = lib.request({
      method: b.method,
      host: dial?.host ?? host,
      port: dial?.port ?? (Number(u.port) || (isHttps ? 443 : 80)),
      path: `${u.pathname}${u.search}`,
      headers,
      ...(isHttps ? { servername: /^[\d.]+$|:/.test(host) ? undefined : host, rejectUnauthorized: !insecure } : {}),
      agent: false,
    }, (res) => {
      const parts: Buffer[] = [];
      let size = 0;
      res.on('data', (d: Buffer) => {
        size += d.length;
        if (size > MAX_BODY) { req.destroy(); return reject(new Error('响应超过 50MB，已停止接收')); }
        parts.push(d);
      });
      res.on('end', () => {
        clearTimeout(t);
        const hs: [string, string][] = [];
        for (let i = 0; i < res.rawHeaders.length; i += 2) hs.push([res.rawHeaders[i], res.rawHeaders[i + 1]]);
        resolve({ status: res.statusCode ?? 0, statusText: res.statusMessage ?? '', headers: hs, body: Buffer.concat(parts) });
      });
      res.on('error', (e) => { clearTimeout(t); reject(friendly(e, host)); });
    });
    // Before connecting: a short timeout means "unreachable" (lets 'auto' fall back to SSH fast).
    // After connecting: a longer one covers a slow server (and big uploads).
    const fire = () => {
      const code = connected ? 'ETIMEDOUT_RESPONSE' : 'CONNECT_TIMEOUT';
      req.destroy(Object.assign(new Error(connected ? `${host} 在 ${Math.round(responseMs / 1000)} 秒内没有响应` : `连接 ${host} 超时`), { code }));
    };
    let t = setTimeout(fire, connectMs);
    req.on('socket', (s) => s.once(isHttps ? 'secureConnect' : 'connect', () => { connected = true; clearTimeout(t); t = setTimeout(fire, responseMs); }));
    req.on('error', (e: any) => { clearTimeout(t); reject(e.code === 'ETIMEDOUT_RESPONSE' ? e : friendly(e, host)); });
    if (b.body) req.write(b.body);
    req.end();
  });
}
