import { spawn, type ChildProcess } from 'child_process';
import http from 'http';

let proxyServer: http.Server | null = null;
let ffmpegProc: ChildProcess | null = null;
let activePort = 0;
let activeRtspUrl = '';
const clients = new Set<http.ServerResponse>();

export function stopRtspProxy(): void {
  if (ffmpegProc) {
    try {
      ffmpegProc.kill('SIGTERM');
    } catch {
      // ignore
    }
    ffmpegProc = null;
  }
  for (const res of clients) {
    try {
      res.end();
    } catch {
      // ignore
    }
  }
  clients.clear();
  if (proxyServer) {
    try {
      proxyServer.close();
    } catch {
      // ignore
    }
    proxyServer = null;
  }
  activePort = 0;
  activeRtspUrl = '';
}

/**
 * Starts a local loopback MJPEG HTTP stream from an RTSP camera URL (e.g., 360 bulb cam / Thingino / V380 / Yoosee)
 * using local ffmpeg on the user's Windows/Linux machine so <img> renders it with zero Chinese app required.
 */
export async function startRtspToMjpegProxy(rtspUrl: string): Promise<{
  ok: boolean;
  mjpegUrl?: string;
  error?: string;
}> {
  if (!/^rtsp:\/\//i.test(rtspUrl.trim())) {
    return { ok: false, error: 'A URL deve começar com rtsp://' };
  }

  if (proxyServer && activeRtspUrl === rtspUrl.trim() && activePort > 0) {
    return { ok: true, mjpegUrl: `http://127.0.0.1:${activePort}/stream` };
  }

  stopRtspProxy();
  activeRtspUrl = rtspUrl.trim();

  return new Promise((resolve) => {
    const boundary = 'bamborcamjpegframe';
    let jpegBuffer = Buffer.alloc(0);

    const server = http.createServer((req, res) => {
      if (req.url !== '/stream') {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': `multipart/x-mixed-replace; boundary=${boundary}`,
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        Pragma: 'no-cache',
        Connection: 'close',
      });
      clients.add(res);
      req.on('close', () => clients.delete(res));
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        stopRtspProxy();
        resolve({ ok: false, error: 'Falha ao abrir porta local para stream MJPEG.' });
        return;
      }
      activePort = addr.port;
      proxyServer = server;

      const ff = spawn(
        'ffmpeg',
        [
          '-rtsp_transport',
          'tcp',
          '-i',
          activeRtspUrl,
          '-f',
          'mjpeg',
          '-q:v',
          '6',
          '-r',
          '10',
          '-vf',
          'scale=960:-1',
          'pipe:1',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      );
      ffmpegProc = ff;

      let resolved = false;
      let errBuf = '';

      ff.on('error', (err) => {
        if (!resolved) {
          resolved = true;
          stopRtspProxy();
          resolve({
            ok: false,
            error: `FFmpeg não encontrado no PATH do Windows (${err.message}). Instale com: winget install Gyan.FFmpeg`,
          });
        }
      });

      ff.stderr?.on('data', (chunk: Buffer) => {
        errBuf += chunk.toString('utf-8').slice(-400);
      });

      ff.stdout?.on('data', (chunk: Buffer) => {
        jpegBuffer = Buffer.concat([jpegBuffer, chunk]);
        while (true) {
          const start = jpegBuffer.indexOf(Buffer.from([0xff, 0xd8]));
          if (start === -1) break;
          const end = jpegBuffer.indexOf(Buffer.from([0xff, 0xd9]), start + 2);
          if (end === -1) break;
          const frame = jpegBuffer.subarray(start, end + 2);
          jpegBuffer = jpegBuffer.subarray(end + 2);

          const header = `--${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`;
          for (const client of clients) {
            try {
              client.write(header);
              client.write(frame);
              client.write('\r\n');
            } catch {
              clients.delete(client);
            }
          }
        }
        if (jpegBuffer.length > 2 * 1024 * 1024) {
          jpegBuffer = Buffer.alloc(0);
        }
      });

      ff.on('close', (code) => {
        if (!resolved) {
          resolved = true;
          stopRtspProxy();
          resolve({
            ok: false,
            error: `FFmpeg encerrou (código ${code}). Verifique URL/usuário RTSP. ${errBuf.slice(-160)}`,
          });
        }
      });

      // Resolve cleanly once ffmpeg stays alive briefly
      setTimeout(() => {
        if (!resolved && ffmpegProc && !ffmpegProc.killed) {
          resolved = true;
          resolve({ ok: true, mjpegUrl: `http://127.0.0.1:${activePort}/stream` });
        }
      }, 900);
    });
  });
}
