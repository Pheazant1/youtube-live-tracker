// Storage-free core: takes the previous state, returns the next state plus what
// changed. Callers decide where state lives (the bundled server/CLI use a JSON file).
//
// Quota design. The YouTube Data API gives 10,000 units/day by default, and
// search.list (the only reliable way to find a channel's current live stream from
// a datacenter IP) costs 100 units. Searching 9 channels every 5 minutes would be
// 259k units/day, 26x the quota. So discovery is split from keep-alive:
//   - keep-alive: one batched videos.list (1 unit per 50 ids) re-verifies videos we
//     already believe are live. 24/7 channels stay live essentially for free.
//   - discovery: search.list runs only inside the first DISCOVERY_WINDOW_MIN minutes
//     of each hour, on demand, or immediately when a tracked stream just ended
//     (so the replacement stream is found without waiting for the next window).

export const DEFAULT_CHANNELS = [
  { id: 'UCYxRlFDqcWM4y7FfpiAN3KQ', name: 'White House',        priority: true  },
  { id: 'UCNye-wNBqNL5ZzHSJj3l8Bg', name: 'Al Jazeera English', priority: false },
  { id: 'UCXIJgqnII2ZOINSWNOGFThA', name: 'Fox News',           priority: false },
  { id: 'UCupvZG-5ko_eiXAupbDfxWw', name: 'CNN',                priority: false },
  { id: 'UCaXkIU1QidjPwiAYu6GcHjg', name: 'MSNBC',              priority: false },
  { id: 'UCb--64Gl51jIEVE-GLDAVTg', name: 'C-SPAN',             priority: true  },
  { id: 'UChqUTb7kYRX8-EiaN3XFrSQ', name: 'Reuters',            priority: false },
  { id: 'UCBi2mrWuNuyYy4gbM6fU18Q', name: 'ABC News',           priority: false },
  { id: 'UCeY0bbntWzzVIaj2z3QigXg', name: 'NBC News',           priority: false },
];

export const DISCOVERY_WINDOW_MIN = 15;

// videos.list: 1 quota unit per call of up to 50 ids.
async function liveVideoMap(ids, apiKey) {
  const map = {};
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    if (!chunk.length) continue;
    const url = `https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${chunk.join(',')}&key=${apiKey}`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      const data = await res.json();
      if (data.error) { console.error('videos.list error:', data.error.message); continue; }
      for (const it of data.items || []) {
        if (it.snippet?.liveBroadcastContent === 'live') {
          map[it.id] = {
            title: it.snippet.title || null,
            thumbnail: it.snippet.thumbnails?.high?.url || `https://i.ytimg.com/vi/${it.id}/hqdefault.jpg`,
          };
        }
      }
    } catch (e) { console.error('videos.list failed:', e.message); }
  }
  return map;
}

// search.list: 100 quota units. Used sparingly, never every run.
async function searchLive(channelId, apiKey) {
  const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&channelId=${channelId}&eventType=live&type=video&key=${apiKey}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    const data = await res.json();
    if (data.error) { console.error(`search.list error for ${channelId}:`, data.error.message); return null; }
    const item = data.items?.[0];
    if (!item?.id?.videoId) return null;
    const vid = item.id.videoId;
    return {
      videoId: vid,
      title: item.snippet?.title || null,
      thumbnail: item.snippet?.thumbnails?.high?.url || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
    };
  } catch (e) { console.error(`search.list failed for ${channelId}:`, e.message); return null; }
}

/**
 * Run one check cycle.
 *
 * @param {object} prevState  map of channelId -> channel status (from a previous run)
 * @param {object} options
 * @param {string}  options.apiKey    YouTube Data API v3 key
 * @param {Array}   [options.channels]  defaults to DEFAULT_CHANNELS
 * @param {boolean} [options.discover]  force/suppress the discovery pass;
 *                                      default: only inside the hourly window
 * @returns {{ state: object, changes: { wentLive: string[], wentOffline: string[], searched: string[] } }}
 */
export async function runCheck(prevState = {}, { apiKey, channels = DEFAULT_CHANNELS, discover } = {}) {
  if (!apiKey) throw new Error('YouTube API key required (YOUTUBE_API_KEY)');

  const now = new Date().toISOString();
  const doDiscovery = discover ?? (new Date().getUTCMinutes() < DISCOVERY_WINDOW_MIN);
  const changes = { wentLive: [], wentOffline: [], searched: [] };

  // Cheap keep-alive: one batched videos.list for everything currently believed live.
  const liveIds = Object.values(prevState).filter(s => s.isLive && s.videoId).map(s => s.videoId);
  const stillLive = await liveVideoMap(liveIds, apiKey);

  const state = {};
  let didSearch = false;

  for (const channel of channels) {
    const prev = prevState[channel.id];
    const prevVid = prev?.isLive ? prev.videoId : null;

    let info = null;
    if (prevVid && stillLive[prevVid]) {
      // Still live on the same video: no discovery spend needed.
      info = { videoId: prevVid, title: stillLive[prevVid].title, thumbnail: stillLive[prevVid].thumbnail };
    } else {
      // Stream ended/rotated, or channel wasn't live. Spend a search if the stream
      // just ended (find its replacement immediately) or we're in the discovery window.
      const ended = !!prevVid && !stillLive[prevVid];
      if (ended || doDiscovery) {
        if (didSearch) await new Promise(r => setTimeout(r, 600)); // space calls out
        info = await searchLive(channel.id, apiKey);
        didSearch = true;
        changes.searched.push(channel.name);
      } else if (prev && !prev.isLive) {
        // Outside the window and wasn't live: carry the previous offline state.
        state[channel.id] = { ...prev, lastCheckedAt: now };
        continue;
      }
    }

    const live = !!info;
    state[channel.id] = {
      channelId: channel.id,
      channelName: channel.name,
      priority: channel.priority,
      isLive: live,
      videoId: live ? info.videoId : null,
      title: live ? (info.title || `${channel.name} LIVE`) : null,
      thumbnail: live ? info.thumbnail : null,
      url: live
        ? `https://www.youtube.com/watch?v=${info.videoId}`
        : `https://www.youtube.com/channel/${channel.id}/live`,
      wentLiveAt: live ? (prev?.isLive ? prev.wentLiveAt : now) : null,
      lastCheckedAt: now,
    };

    if (live && !prev?.isLive) changes.wentLive.push(channel.name);
    if (!live && prev?.isLive) changes.wentOffline.push(channel.name);
  }

  return { state, changes };
}
