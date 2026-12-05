import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import type { ClientToServerMessage, ServerToClientMessage } from '@motion-party/shared';
import { getLanNetworkInfo } from './network.js';
import { RoomManager } from './room-manager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');
const HOST_DIST = process.env.HOST_DIST_DIR ?? path.join(REPO_ROOT, 'apps/host-web/dist');
const CONTROLLER_DIST =
  process.env.CONTROLLER_DIST_DIR ?? path.join(REPO_ROOT, 'apps/controller-mobile/dist');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
};

function tryServeStatic(
  res: http.ServerResponse,
  distDir: string,
  relPath: string,
): boolean {
  if (!fs.existsSync(distDir)) return false;
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  let target = path.join(distDir, safePath === '' || safePath === '/' ? 'index.html' : safePath);

  if (!target.startsWith(distDir)) return false;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    target = path.join(distDir, 'index.html');
  }
  if (!fs.existsSync(target)) return false;

  const ext = path.extname(target).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const isHashedAsset = target.includes(`${path.sep}assets${path.sep}`);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': isHashedAsset
      ? 'public, max-age=31536000, immutable'
      : 'no-cache, no-store, must-revalidate',
  });
  fs.createReadStream(target).pipe(res);
  return true;
}

export interface SignalingServerInstance {
  httpServer: http.Server;
  wss: WebSocketServer;
  roomManager: RoomManager;
  port: number;
  close(): Promise<void>;
}

export async function createSignalingServer(
  port = 3001,
  host = '0.0.0.0',
): Promise<SignalingServerInstance> {
  const roomManager = new RoomManager();

  const httpServer = http.createServer((req, res) => {
    const url = req.url ?? '/';
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (url.startsWith('/api/health')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, rooms: roomManager.getRoomCount() }));
      return;
    }

    if (url.startsWith('/api/network-info')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(getLanNetworkInfo()));
      return;
    }

    const parsedUrl = new URL(url, 'http://localhost');
    const pathname = parsedUrl.pathname;

    if (pathname === '/controller') {
      res.writeHead(302, { Location: `/controller/${parsedUrl.search}` });
      res.end();
      return;
    }

    if (pathname.startsWith('/controller/')) {
      const subPath = pathname.slice('/controller/'.length);
      if (tryServeStatic(res, CONTROLLER_DIST, subPath)) return;
    }

    if (!pathname.startsWith('/api/') && !pathname.startsWith('/ws')) {
      if (tryServeStatic(res, HOST_DIST, pathname.replace(/^\/+/, ''))) return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

  wss.on('connection', (socket: WebSocket) => {
    const peerId = roomManager.createPeerId();
    const transport = {
      send(message: ServerToClientMessage): void {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify(message));
        }
      },
    };

    socket.on('message', (raw) => {
      try {
        const parsed = JSON.parse(raw.toString()) as ClientToServerMessage;
        if (!parsed || typeof parsed.type !== 'string') return;
        roomManager.handleMessage(peerId, transport, parsed);
      } catch {
        transport.send({
          type: 'error',
          code: 'INVALID_JSON',
          message: 'Mensaje mal formado.',
        });
      }
    });

    socket.on('close', () => {
      roomManager.removePeer(peerId);
    });

    socket.on('error', () => {
      roomManager.removePeer(peerId);
    });
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, host, () => {
      httpServer.off('error', reject);
      resolve();
    });
  });

  const address = httpServer.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;

  return {
    httpServer,
    wss,
    roomManager,
    port: actualPort,
    close: async () => {
      for (const client of wss.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
