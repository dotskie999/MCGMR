import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const files = new Map([
  ['/hr/payroll', ['payroll.html', 'text/html; charset=utf-8']],
  ['/payroll.js', ['payroll.js', 'text/javascript; charset=utf-8']],
  ['/vendor/write-excel-file-4.1.18.min.js', ['vendor/write-excel-file-4.1.18.min.js', 'text/javascript; charset=utf-8']],
  ['/hr/schedule', ['schedule.html', 'text/html; charset=utf-8']],
  ['/schedule', ['schedule.html', 'text/html; charset=utf-8']],
  ['/schedule.js', ['schedule.js', 'text/javascript; charset=utf-8']],
  ['/hr', ['hr.html', 'text/html; charset=utf-8']],
  ['/attendance', ['attendance.html', 'text/html; charset=utf-8']],
  ['/attendance.js', ['attendance.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/mcgmr-logo.png', ['mcgmr-logo.png', 'image/png']],
  ['/favicon.ico', ['mcgmr-logo.png', 'image/png']]
]);

function reply(response, status, body, type = 'application/json') {
  response.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; worker-src 'self' blob:; img-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
  });
  response.end(type === 'application/json' ? JSON.stringify(body) : body);
}

export function serveLocal({ port, handler, attendance, banner, description }) {
  const host = `localhost:${port}`;
  const origin = `http://${host}`;
  const server = createServer(async (request, response) => {
    try {
      if (request.headers.host !== host) return reply(response, 403, { message: 'Use the localhost URL.' });
      const url = new URL(request.url, origin);
      const path = url.pathname;
      if (path === '/' && request.method === 'GET') {
        response.writeHead(307, { Location: '/hr', 'Cache-Control': 'no-store' });
        return response.end();
      }
      if (path === '/api/hr' || path === '/api/attendance') {
        const options = { method: request.method, headers: request.headers };
        if (request.method === 'POST') {
          const chunks = [];
          let length = 0;
          for await (const chunk of request) {
            length += chunk.length;
            if (length > (path === '/api/hr' ? 2_200_000 : 512)) return reply(response, 413, { ok: false, message: 'The request is too large.' });
            chunks.push(chunk);
          }
          options.body = Buffer.concat(chunks);
        }
        const endpoint = path === '/api/hr' ? handler : attendance;
        const result = await endpoint.fetch(new Request(origin + path + url.search, options));
        response.writeHead(result.status, Object.fromEntries(result.headers));
        response.end(Buffer.from(await result.arrayBuffer()));
        return;
      }
      const asset = files.get(path.replace(/\/$/, ''));
      if (request.method !== 'GET' || !asset) return reply(response, 404, { message: 'Not found.' });
      const [file, type] = asset;
      let body = await readFile(new URL(`../public/${file}`, import.meta.url), file === 'hr.html' ? 'utf8' : undefined);
      if (file === 'hr.html') body = body.replace('<main class="frame">', `<main class="frame">\n    <p class="notice">${banner}</p>`);
      reply(response, 200, body, type);
    } catch {
      if (!response.headersSent) reply(response, 500, { ok: false, message: 'The local server could not complete the request.' });
      else response.end();
    }
  });
  server.on('error', error => {
    if (error.code === 'EADDRINUSE') console.error(`Port ${port} is already in use. Choose another local port.`);
    else console.error(`The local server could not start (${error.code || 'unknown error'}).`);
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => console.log(`MaCaGarMaRod HR ${description} running at ${origin}`));
  return server;
}
