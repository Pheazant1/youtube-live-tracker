#!/usr/bin/env node
// One-shot check: reads/writes the same state file as the server, prints a table.
// --discover forces the expensive search pass regardless of the hourly window.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { runCheck, DEFAULT_CHANNELS } from './tracker.js';

const STATE_FILE = new URL('../data/state.json', import.meta.url);
const discover = process.argv.includes('--discover') ? true : undefined;

let prevState = {};
try { prevState = JSON.parse(await readFile(STATE_FILE, 'utf8')); } catch {}

let channels = DEFAULT_CHANNELS;
try {
  const parsed = JSON.parse(await readFile(new URL('../channels.json', import.meta.url), 'utf8'));
  if (Array.isArray(parsed) && parsed.length) channels = parsed;
} catch {}

const { state, changes } = await runCheck(prevState, {
  apiKey: process.env.YOUTUBE_API_KEY,
  channels,
  discover,
});

await mkdir(new URL('../data/', import.meta.url), { recursive: true });
await writeFile(STATE_FILE, JSON.stringify(state, null, 2));

const rows = Object.values(state);
const nameWidth = Math.max(...rows.map(r => r.channelName.length), 7) + 2;
console.log(`\n${'CHANNEL'.padEnd(nameWidth)} STATUS   TITLE`);
for (const r of rows) {
  const status = r.isLive ? 'LIVE  ' : 'off   ';
  console.log(`${r.channelName.padEnd(nameWidth)} ${status}  ${r.isLive ? (r.title || '') : ''}`);
}
if (changes.searched.length) console.log(`\ndiscovery spent on: ${changes.searched.join(', ')}`);
console.log();
