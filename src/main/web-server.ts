import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { serializeError, type IpcEventLike } from './ipc';

/** Requests larger than this are rejected before they are parsed. */
const MAX_BODY_BYTES = 10_000_000;
/** The page identifies itself with a UUID its event stream is keyed by. */
const CLIENT_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};

/**
 * Everything the page loads comes from this origin. Remote images and other
 * hosts stay blocked on purpose: a local-first page should not let a pasted
 * link or a model's markdown make the browser phone home.
 */
export const DEFAULT_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'"
].join('; ');

type ChannelHandler = (event: IpcEventLike, ...args: unknown[]) => Promise<unknown>;

export type WebChannelResolver = (channel: string) => ChannelHandler | null;

export interface WebServerOptions {
  /** Resolves a channel to its handler; null means this surface does not offer it. */
  resolve: WebChannelResolver;
  /** First port to try. An occupied port steps to the next one; 0 lets the OS choose. */
  port?: number;
  /** Session token the page must echo; random unless injected (tests). */
  token?: string;
  /** Directory holding the built web page; defaults to the build output. */
  root?: string;
  /** Sent on every response; null leaves it out. */
  contentSecurityPolicy?: string | null;
  /** Ports tried from `port` on before the OS is asked for any free one. */
  portAttempts?: number;
}

export interface WebServer {
  origin: string;
  port: number;
  token: string;
  /** Pushes an event to every open page. */
  broadcast(channel: string, payload: unknown): void;
  /** Pages with an open event stream right now. */
  clientCount(): number;
  close(): Promise<void>;
}

function frame(channel: string, payload: unknown): string {
  return `data: ${JSON.stringify({ channel, payload })}\n\n`;
}

/** Constant-time on equal lengths, so a wrong guess learns nothing from timing. */
function tokenEquals(expected: string, actual: unknown): boolean {
  if (typeof actual !== 'string') return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(actual);
  return left.length === right.length && timingSafeEqual(left, right);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Loopback-only HTTP transport for the same validated handlers the Electron
 * window uses. The page must prove two things on every call: that it was
 * served by this process (the token, which only this server's index.html
 * carries) and that the request comes from its own origin (so a page on
 * another site — or a rebinding hostname — cannot drive the local vault).
 */
export async function startWebServer(options: WebServerOptions): Promise<WebServer> {
  const token = options.token ?? randomBytes(32).toString('hex');
  const root = resolve(options.root ?? resolve(__dirname, '../web'));
  const policy =
    options.contentSecurityPolicy === undefined
      ? DEFAULT_CONTENT_SECURITY_POLICY
      : options.contentSecurityPolicy;
  const clients = new Map<string, ServerResponse>();
  const server = createServer();
  let port = 0;
  const origin = () => `http://127.0.0.1:${port}`;

  function contentSecurityPolicy(nonce?: string): string | null {
    if (policy === null) return null;
    // The nonce widens script-src for the page's one inline script. It has to
    // go into that directive: a second script-src in the same policy is ignored.
    return nonce ? policy.replace('script-src ', `script-src 'nonce-${nonce}' `) : policy;
  }

  function securityHeaders(nonce?: string): Record<string, string> {
    const csp = contentSecurityPolicy(nonce);
    return {
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      ...(csp !== null ? { 'Content-Security-Policy': csp } : {})
    };
  }

  function sendJson(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, {
      ...securityHeaders(),
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(body));
  }

  function reject(res: ServerResponse, status: number): void {
    res.writeHead(status, {
      ...securityHeaders(),
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end();
  }

  async function readBody(req: IncomingMessage): Promise<string | null> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      size += buffer.length;
      // Stop reading instead of throwing mid-stream: the client still gets a
      // real 413 rather than a reset connection.
      if (size > MAX_BODY_BYTES) return null;
      chunks.push(buffer);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  function writeEvent(res: ServerResponse, channel: string, payload: unknown): void {
    if (!res.writableEnded && !res.destroyed) res.write(frame(channel, payload));
  }

  /** The event stream every page keeps open; requests below must name it. */
  async function events(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const id = url.searchParams.get('id');
    if (
      req.method !== 'GET' ||
      !tokenEquals(token, url.searchParams.get('token')) ||
      !id ||
      !CLIENT_ID.test(id)
    ) {
      reject(res, 403);
      return;
    }
    res.writeHead(200, {
      ...securityHeaders(),
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform'
    });
    res.write(': connected\n\n');
    // A page that reconnects (sleep, network change) keeps its id and takes
    // over the slot; the stale stream is closed.
    clients.get(id)?.end();
    clients.set(id, res);
    req.on('close', () => {
      if (clients.get(id) === res) clients.delete(id);
    });
  }

  async function invoke(req: IncomingMessage, res: ServerResponse, host: string): Promise<void> {
    if (
      req.method !== 'POST' ||
      req.headers.origin !== `http://${host}` ||
      !tokenEquals(token, req.headers['x-asaki-token']) ||
      !String(req.headers['content-type']).startsWith('application/json')
    ) {
      reject(res, 403);
      return;
    }
    const body = await readBody(req);
    if (body === null) {
      sendJson(res, 413, { error: '请求过大。' });
      return;
    }
    let input: unknown;
    try {
      input = JSON.parse(body);
    } catch {
      sendJson(res, 400, { error: '请求格式无效。' });
      return;
    }
    if (
      !isRecord(input) ||
      typeof input['channel'] !== 'string' ||
      !Array.isArray(input['args']) ||
      typeof input['clientId'] !== 'string'
    ) {
      sendJson(res, 400, { error: '请求格式无效。' });
      return;
    }
    const handler = options.resolve(input['channel']);
    if (!handler) {
      sendJson(res, 501, { error: '这个操作在本地 Web 版中不可用，请使用桌面版。' });
      return;
    }
    // Handler events (a chat turn, video progress) go to the page that asked,
    // through the stream it opened; broadcasts are separate.
    const client = clients.get(input['clientId']);
    if (!client || client.writableEnded) {
      sendJson(res, 400, { error: '页面与本地服务的连接已断开，请刷新页面。' });
      return;
    }
    const event: IpcEventLike = {
      sender: {
        send: (channel: string, payload: unknown) => writeEvent(client, channel, payload),
        isDestroyed: () => client.writableEnded || client.destroyed
      }
    };
    try {
      const value = await handler(event, ...(input['args'] as unknown[]));
      sendJson(res, 200, { value });
    } catch (error) {
      sendJson(res, 500, { error: serializeError(error).message });
    }
  }

  async function serveStatic(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL
  ): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      reject(res, 405);
      return;
    }
    let relative: string;
    try {
      relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    } catch {
      reject(res, 400);
      return;
    }
    const file = resolve(root, relative);
    // `resolve` has already folded `..`; anything left the folder is refused.
    if (file === root || !file.startsWith(root + sep)) {
      reject(res, 403);
      return;
    }
    let data: Buffer;
    try {
      data = await readFile(file);
    } catch {
      reject(res, 404);
      return;
    }
    const isPage = extname(file) === '.html';
    let nonce: string | undefined;
    if (isPage) {
      // The token rides in a nonce'd inline script: no other inline script is
      // ever allowed, and the page cannot run without its token.
      const head = data.toString('utf8');
      if (!head.includes('</head>')) {
        sendJson(res, 500, { error: '本地页面文件不完整，请重新构建。' });
        return;
      }
      nonce = randomBytes(16).toString('base64');
      data = Buffer.from(
        head.replace(
          '</head>',
          `<script nonce="${nonce}">window.__ASAKI_TOKEN__=${JSON.stringify(token)}</script></head>`
        )
      );
    }
    res.writeHead(200, {
      ...securityHeaders(nonce),
      'Content-Type': MIME_TYPES[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': isPage ? 'no-store' : 'no-cache'
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  server.on('request', (req, res) => {
    void (async () => {
      const host = req.headers.host;
      // Only the two loopback spellings this process answers on. Anything
      // else — a rebinding name, a LAN address — never reaches a handler.
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
        reject(res, 403);
        return;
      }
      let url: URL;
      try {
        url = new URL(req.url ?? '/', origin());
      } catch {
        reject(res, 400);
        return;
      }
      if (url.pathname === '/api/events') await events(req, res, url);
      else if (url.pathname === '/api/invoke') await invoke(req, res, host);
      else await serveStatic(req, res, url);
    })().catch(() => {
      // An answer already started (an event stream) can only be dropped.
      if (res.headersSent) res.destroy();
      else reject(res, 500);
    });
  });

  function listen(candidate: number): Promise<void> {
    return new Promise((settle, fail) => {
      const onError = (error: NodeJS.ErrnoException) => {
        server.off('listening', onListening);
        fail(error);
      };
      const onListening = () => {
        server.off('error', onError);
        settle();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(candidate, '127.0.0.1');
    });
  }

  const firstPort = options.port ?? 5173;
  const attempts = Math.max(1, options.portAttempts ?? 10);
  let listening = false;
  for (let attempt = 0; attempt < attempts && !listening; attempt += 1) {
    const candidate = firstPort === 0 ? 0 : firstPort + attempt;
    if (candidate > 65535) break;
    try {
      await listen(candidate);
      listening = true;
    } catch (error) {
      // Only a taken port moves on; anything else (permissions, a bad
      // address) is a real failure and must not be hidden.
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    }
  }
  if (!listening) await listen(0);
  const address = server.address();
  port = typeof address === 'object' && address !== null ? address.port : firstPort;

  return {
    origin: origin(),
    port,
    token,
    broadcast(channel, payload) {
      for (const client of clients.values()) writeEvent(client, channel, payload);
    },
    clientCount: () => clients.size,
    async close() {
      for (const client of clients.values()) client.end();
      clients.clear();
      await new Promise<void>((settle) => {
        server.close(() => settle());
        server.closeAllConnections();
      });
    }
  };
}
