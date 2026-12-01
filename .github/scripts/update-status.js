'use strict';

const fs = require('fs');
const path = require('path');

const REPO_OWNER = 'GIRLsAB';
const REPO_NAME = 'LivefyIPTV';
const STATUS_FILE = path.resolve(__dirname, '..', '..', 'public', 'data', 'status.json');

const ENDPOINTS = [
  { id: 'gh_home', name: 'GitHub Pages Home (/)', url: 'https://girlsab.github.io/LivefyIPTV/' },
  { id: 'gh_web', name: 'GitHub Pages WEB (/WEB)', url: 'https://girlsab.github.io/LivefyIPTV/WEB/' },
  { id: 'gh_apps', name: 'GitHub Pages APPs (/APPs)', url: 'https://girlsab.github.io/LivefyIPTV/APPs/' },
  { id: 'gh_roadmap', name: 'GitHub Pages RoadMap (/RoadMap)', url: 'https://girlsab.github.io/LivefyIPTV/RoadMap/' },
  { id: 'gh_status', name: 'GitHub Pages Status (/Status)', url: 'https://girlsab.github.io/LivefyIPTV/Status/' },
  { id: 'fb_home', name: 'Firebase Hosting (livefyiptv.web.app)', url: 'https://livefyiptv.web.app/' },
  { id: 'gh_api', name: 'GitHub Releases API', url: `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases?per_page=1` },
  { id: 'hls_proxy', name: 'HLS Proxy Worker', url: 'https://white-meadow-5b0f.sksuruj345.workers.dev/' },
];

function classifyAssetPlatform(name) {
  const lower = String(name || '').toLowerCase();
  if (lower.endsWith('.apk') || lower.endsWith('.aab')) return 'android';
  if (lower.endsWith('.exe') || lower.endsWith('.msi') || lower.includes('-win-')) return 'windows';
  if (lower.endsWith('.dmg') || lower.includes('-mac-') || lower.includes('macos')) return 'macos';
  if (lower.endsWith('.appimage') || lower.endsWith('.deb') || lower.includes('-linux-')) return 'linux';
  if (lower.endsWith('.ipa') || lower.includes('-ios-')) return 'ios';
  if (lower.includes('-web') && lower.endsWith('.zip')) return 'web';
  return null;
}

async function probeEndpoint(ep) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  const start = Date.now();
  try {
    const res = await fetch(ep.url, {
      method: 'GET',
      signal: controller.signal,
      headers: { 'User-Agent': 'LivefyIPTV-StatusMonitor/1.0' },
    });
    const latencyMs = Math.max(1, Date.now() - start);
    const up = res.ok || res.status < 500;
    return {
      id: ep.id,
      name: ep.name,
      url: ep.url,
      status: up ? (latencyMs > 3000 ? 'degraded' : 'up') : 'down',
      httpCode: res.status,
      latencyMs,
    };
  } catch (_) {
    return {
      id: ep.id,
      name: ep.name,
      url: ep.url,
      status: 'down',
      httpCode: 0,
      latencyMs: Math.max(1, Date.now() - start),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchGitHubStats() {
  const perPlatformDownloads = { android: 0, windows: 0, macos: 0, linux: 0, ios: 0, web: 0 };
  let totalReleaseDownloads = 0;
  let latestTag = 'v1.1.02';

  try {
    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'LivefyIPTV-StatusMonitor/1.0',
    };
    if (process.env.GITHUB_TOKEN) {
      headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    }
    const res = await fetch(`https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases?per_page=30`, { headers });
    if (res.ok) {
      const releases = await res.json();
      if (Array.isArray(releases) && releases.length > 0) {
        latestTag = releases[0].tag_name || latestTag;
        releases.forEach((rel) => {
          (rel.assets || []).forEach((asset) => {
            const count = Number(asset.download_count) || 0;
            totalReleaseDownloads += count;
            const plat = classifyAssetPlatform(asset.name);
            if (plat) perPlatformDownloads[plat] += count;
          });
        });
      }
    }
  } catch (_) {}

  return { latestTag, totalReleaseDownloads, perPlatformDownloads };
}

async function main() {
  let prev = { history: [] };
  try {
    if (fs.existsSync(STATUS_FILE)) {
      prev = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));
    }
  } catch (_) {
    prev = { history: [] };
  }

  const [endpoints, github] = await Promise.all([
    Promise.all(ENDPOINTS.map(probeEndpoint)),
    fetchGitHubStats(),
  ]);

  const upCount = endpoints.filter((e) => e.status === 'up').length;
  const downCount = endpoints.filter((e) => e.status === 'down').length;
  const avgLatencyMs = Math.round(endpoints.reduce((a, b) => a + b.latencyMs, 0) / Math.max(1, endpoints.length));
  const overallStatus = downCount === 0 ? 'operational' : upCount > 0 ? 'degraded' : 'down';

  const history = Array.isArray(prev.history) ? prev.history.slice(-89) : [];
  history.push({
    timestamp: new Date().toISOString(),
    status: overallStatus === 'operational' ? 'up' : overallStatus,
    avgLatencyMs,
    upCount,
    totalCount: endpoints.length,
  });

  const healthyRuns = history.filter((h) => h.status === 'up').length;
  const uptimePercent = Number(((healthyRuns / Math.max(1, history.length)) * 100).toFixed(2));

  const nextPayload = {
    generatedAt: new Date().toISOString(),
    overallStatus,
    uptimePercent,
    endpoints,
    github,
    history,
  };

  fs.mkdirSync(path.dirname(STATUS_FILE), { recursive: true });
  fs.writeFileSync(STATUS_FILE, `${JSON.stringify(nextPayload, null, 2)}\n`, 'utf8');
  console.log(`Updated ${STATUS_FILE}: ${overallStatus}, uptime=${uptimePercent}%, downloads=${github.totalReleaseDownloads}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
