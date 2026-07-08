import http from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { runCheck, DEFAULT_CHANNELS } from './tracker.js';

const PORT = Number(process.env.PORT) || 3000;
const POLL_MINUTES = Number(process.env.POLL_MINUTES) || 5;
const STATE_FILE = new URL('../data/state.json', import.meta.url);

// Optional channels.json in the project root overrides the default watchlist.
async function loadChannels() {
  try {
    const raw = await readFile(new URL('../channels.json', import.meta.url), 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length) return parsed;
  } catch {}
  return DEFAULT_CHANNELS;
}

async function loadState() {
  try { return JSON.parse(await readFile(STATE_FILE, 'utf8')); } catch { return {}; }
}

async function saveState(state) {
  await mkdir(new URL('../data/', import.meta.url), { recursive: true });
  await writeFile(STATE_FILE, JSON.stringify(state, null, 2));
}

let state = await loadState();
const channels = await loadChannels();

async function poll() {
  try {
    const result = await runCheck(state, { apiKey: process.env.YOUTUBE_API_KEY, channels });
    state = result.state;
    await saveState(state);
    const { wentLive, wentOffline, searched } = result.changes;
    for (const name of wentLive) console.log(`LIVE: ${name}`);
    for (const name of wentOffline) console.log(`offline: ${name}`);
    if (searched.length) console.log(`(discovery spent on: ${searched.join(', ')})`);
  } catch (e) {
    console.error('poll failed:', e.message);
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (url.pathname === '/streams') {
    const all = Object.values(state);
    const liveOnly = url.searchParams.get('live') === '1';
    res.end(JSON.stringify(liveOnly ? all.filter(s => s.isLive) : all));
    return;
  }
  if (url.pathname === '/') {
    res.end(JSON.stringify({
      endpoints: { '/streams': 'all watched channels', '/streams?live=1': 'currently live only' },
      channels: channels.length,
      poll_minutes: POLL_MINUTES,
    }));
    return;
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: 'Not found' }));
});

server.listen(PORT, () => {
  console.log(`youtube-live-tracker on http://localhost:${PORT} (polling every ${POLL_MINUTES} min)`);
});

await poll();
setInterval(poll, POLL_MINUTES * 60 * 1000);
