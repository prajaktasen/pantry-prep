/* Starts PantryPrep with a temporary public https address, so a phone on any network can open the
   QR code link (local Wi-Fi often blocks phones from reaching a laptop).

       npm run start:phone

   Uses Cloudflare's free quick tunnel (`brew install cloudflared`, no account needed). The address
   changes every time and stops working when you press Ctrl+C. Open the app on your laptop at
   http://localhost:8000 as usual; only the QR code uses the tunnel address. */

import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || '8000';
const children = [];
const stop = code => {
  for (const c of children) c.kill();
  process.exit(code);
};
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

const tunnel = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${PORT}`], {stdio: ['ignore', 'pipe', 'pipe']});
children.push(tunnel);
tunnel.on('error', e => {
  console.error(e.code === 'ENOENT'
    ? 'cloudflared is not installed. Install it with: brew install cloudflared'
    : `Could not start cloudflared: ${e.message}`);
  stop(1);
});
tunnel.on('exit', code => {
  console.error(`The tunnel stopped (cloudflared exited with code ${code}).`);
  stop(1);
});

let started = false;
const timer = setTimeout(() => {
  if (!started) {
    console.error('The tunnel did not start within 30 seconds. Check your internet connection and retry.');
    stop(1);
  }
}, 30000);

const watch = chunk => {
  const url = !started && String(chunk).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)?.[0];
  if (!url) return;
  started = true;
  clearTimeout(timer);
  console.log(`Phone link address: ${url}`);
  // The tunnel reaches the server on this computer, so the server doesn't need to accept Wi-Fi connections
  const server = spawn(process.execPath, [path.join(here, 'server.js')], {
    stdio: 'inherit',
    env: {...process.env, PUBLIC_URL: url, HOST: '127.0.0.1', PORT}
  });
  children.push(server);
  server.on('exit', code => stop(code ?? 0));
};
tunnel.stdout.on('data', watch);
tunnel.stderr.on('data', watch);
