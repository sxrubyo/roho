'use strict';

const https = require('node:https');
const VIDEO_ID = /^[a-zA-Z0-9_-]{11}$/;
const YOUTUBE_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'];
const recent = new Map();
const searching = new Map();

function directYoutubeId(query) {
  if (VIDEO_ID.test(query)) return query;
  try {
    const bareLink = /^(?:(?:www\.|m\.|music\.)?youtube\.com|youtu\.be)\//i.test(query);
    const url = new URL(bareLink ? 'https://' + query : query);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    let id;
    if (url.hostname === 'youtu.be') id = url.pathname.split('/')[1];
    if (YOUTUBE_HOSTS.includes(url.hostname)) {
      id = url.pathname === '/watch' ? url.searchParams.get('v') : url.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/)?.[1];
    }
    return typeof id === 'string' && VIDEO_ID.test(id) ? id : null;
  } catch { return null; }
}

function firstYoutubeResult(content, query) {
  try {
    const data = JSON.parse(content.trim().replace(/;$/, ''));
    const columns = data.contents?.twoColumnSearchResultsRenderer || data.contents?.oneColumnSearchResultsRenderer;
    const sections = (columns?.primaryContents || columns?.contents)?.sectionListRenderer?.contents || [];
    for (const section of sections) {
      const entries = section.itemSectionRenderer?.contents || [];
      for (const entry of entries) {
        const video = entry.videoRenderer || entry.compactVideoRenderer;
        if (VIDEO_ID.test(video?.videoId || '')) {
          const title = video.title?.runs?.map((run) => run.text).join('') || video.title?.simpleText || query;
          return { video: { videoId: video.videoId, title } };
        }
      }
    }
    return { video: null, retry: !columns };
  } catch {}
  return { video: null, retry: true };
}

function requestSearch(query) {
  return new Promise((resolve) => {
    const url = new URL('https://www.youtube.com/results');
    url.searchParams.set('search_query', query);
    url.searchParams.set('hl', 'es');
    const retry = { video: null, retry: true };
    const request = https.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/132.0.0.0 Safari/537.36',
        'Accept-Language': 'es-CO,es;q=0.9,en;q=0.8'
      },
      signal: AbortSignal.timeout(5000)
    }, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        resolve({ video: null, retry: response.statusCode >= 500 });
        return;
      }
      let body = '';
      let start = -1;
      let cursor = 0;
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
        if (start < 0) {
          const marker = /(?:var ytInitialData|window\["ytInitialData"\])\s*=\s*/g;
          marker.lastIndex = Math.max(0, cursor - 100);
          if (marker.exec(body)) start = marker.lastIndex;
        }
        const end = start >= 0 ? body.indexOf('</script>', Math.max(start, cursor - 10)) : -1;
        if (end >= 0 || body.length > 3_000_000) {
          resolve(end >= 0 ? firstYoutubeResult(body.slice(start, end), query) : retry);
          response.destroy();
        }
        cursor = body.length;
      });
      response.on('error', () => resolve(retry));
      response.on('end', () => resolve(retry));
    });
    request.on('error', () => resolve(retry));
  });
}

async function resolveYoutubeVideoId(rawQuery) {
  const query = rawQuery.trim().normalize('NFC').replace(/\s+/g, ' ');
  const direct = directYoutubeId(query);
  if (direct) return { videoId: direct, title: '' };
  if (!query || /^https?:\/\/|^(?:[\w-]+\.)+[\w-]+\//i.test(query)) return null;
  const key = query.toLowerCase();
  const cached = recent.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.video;
  if (!searching.has(key)) {
    const pending = (async () => {
      let result = await requestSearch(query);
      if (result.retry) result = await requestSearch(query);
      if (result.video) {
        recent.delete(key);
        if (recent.size >= 80) recent.delete(recent.keys().next().value);
        recent.set(key, { video: result.video, expiresAt: Date.now() + 15 * 60_000 });
      }
      return result.video;
    })().finally(() => searching.delete(key));
    searching.set(key, pending);
  }
  return searching.get(key);
}

function youtubeParams(videoId) {
  const contentId = 'v=' + videoId;
  const url = 'https://www.youtube.com/watch?v=' + videoId;
  return { contentId, params: { contentId, contentTarget: url, target: url } };
}

module.exports = { VIDEO_ID, resolveYoutubeVideoId, youtubeParams };
