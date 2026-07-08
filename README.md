# youtube-live-tracker

Track which YouTube channels are live right now, without burning through the API quota.

The YouTube Data API gives 10,000 units/day by default, and `search.list`, the only reliable way to find a channel's current live stream from a server, costs **100 units per call**. Naively polling 9 channels every 5 minutes costs ~259,000 units/day, 26x the quota. This tracker does it with a fraction of that by splitting the work into two passes:

- **Keep-alive (cheap, every run):** one batched `videos.list` call (1 unit per 50 videos) re-verifies every stream we already believe is live. A 24/7 news channel stays marked live essentially for free.
- **Discovery (expensive, rare):** `search.list` runs only during the first 15 minutes of each hour, on demand (`--discover`), or immediately for a channel whose stream just ended, so its replacement stream is caught without waiting for the next window.

State survives restarts via a JSON file, so a redeploy doesn't trigger a full re-discovery.

## Setup

Requires Node 20+ and a [YouTube Data API v3 key](https://console.cloud.google.com/apis/library/youtube.googleapis.com) (free).

```bash
cp .env.example .env    # put your key in it
```

## Server

```bash
node --env-file=.env src/server.js
```

Polls in the background (default every 5 minutes, `POLL_MINUTES` to change) and serves:

| Endpoint | Description |
|---|---|
| `GET /streams` | all watched channels with live status |
| `GET /streams?live=1` | currently live only |

Each channel entry:

```json
{
  "channelId": "UCb--64Gl51jIEVE-GLDAVTg",
  "channelName": "C-SPAN",
  "priority": true,
  "isLive": true,
  "videoId": "dQw4w9WgXcQ",
  "title": "House Session",
  "thumbnail": "https://i.ytimg.com/vi/.../hqdefault.jpg",
  "url": "https://www.youtube.com/watch?v=...",
  "wentLiveAt": "2026-07-07T14:00:12.000Z",
  "lastCheckedAt": "2026-07-07T15:05:00.000Z"
}
```

## One-shot CLI

```bash
node --env-file=.env src/cli.js             # single check, prints a table
node --env-file=.env src/cli.js --discover  # force the search pass
```

## Custom watchlist

The default list watches 9 US news and government channels (defined in `src/tracker.js`). To watch your own, create `channels.json` in the project root:

```json
[
  { "id": "UCxxxxxxxxxxxxxxxxxxxxxx", "name": "My Channel", "priority": false }
]
```

## Quota math

Keep-alive costs at most 1 unit per poll (`videos.list` batches 50 ids per call), so ~288 units/day at 5-minute polling. Discovery is the expensive part: each `search.list` is 100 units, and only channels that are **not** currently live get searched, only inside the 15-minute hourly window (3 polls at the default interval). Worst case per day:

```
offline_channels x 3 searches/hour x 24 hours x 100 units
```

Watching mostly 24/7 streams keeps that near zero, since live channels never search. If you watch many usually-offline channels, widen `POLL_MINUTES` or shrink `DISCOVERY_WINDOW_MIN` to fit your budget; a channel whose stream just ended still gets an immediate search outside the window, so transitions stay fast.

No dependencies.
