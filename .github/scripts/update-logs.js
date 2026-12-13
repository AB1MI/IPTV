'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DEFAULT_OUT_FILE = path.join(PUBLIC_DIR, 'data', 'change-logs.json');
const ANDROID_OUT_FILE = path.join(ROOT_DIR, 'app', 'src', 'main', 'assets', 'web', 'data', 'change-logs.json');
const STATUS_FILE = path.join(PUBLIC_DIR, 'data', 'status.json');
const STREAM_STATUS_FILE = path.join(PUBLIC_DIR, 'data', 'stream-status.json');

const REPO_OWNER = 'ADMsHUB';
const REPO_NAME = 'IPTV';
const MAX_COMMITS = 40;
const MAX_DIFF_COMMITS = 18;
const MAX_PATCH_LINES = 42;
const MAX_PATCH_CHARS = 2400;

const WATCHED_SITE_TARGETS = [
  { route: '/', rel: 'index.html' },
  { route: '/portal.js', rel: 'portal.js' },
  { route: '/portal.css', rel: 'portal.css' },
  { route: '/WEB/', rel: 'WEB/index.html' },
  { route: '/ADsWEB/', rel: 'ADsWEB/index.html' },
  { route: '/app.js', rel: 'app.js' },
  { route: '/styles.css', rel: 'styles.css' },
  { route: '/APPs/', rel: 'APPs/index.html' },
  { route: '/RoadMap/', rel: 'RoadMap/index.html' },
  { route: '/Status/', rel: 'Status/index.html' },
  { route: '/Status/Log/', rel: 'Status/Log/index.html' },
];

function parseOutArg() {
  const arg = process.argv.find((a) => a.startsWith('--out='));
  if (!arg) return DEFAULT_OUT_FILE;
  return path.resolve(ROOT_DIR, arg.slice('--out='.length));
}

function safeReadJson(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (_) {}
  return fallback;
}

function trimPatchText(raw) {
  const lines = String(raw || '').split('\n');
  const trimmed = lines.slice(0, MAX_PATCH_LINES).join('\n');
  if (trimmed.length > MAX_PATCH_CHARS) {
    return `${trimmed.slice(0, MAX_PATCH_CHARS)}\n... [diff truncated]`;
  }
  if (lines.length > MAX_PATCH_LINES) {
    return `${trimmed}\n... [${lines.length - MAX_PATCH_LINES} more lines]`;
  }
  return trimmed;
}

function extractCommitPatchByFile(sha) {
  const byFile = new Map();
  try {
    const rawDiff = execFileSync(
      'git',
      ['show', '--format=', '--unified=2', '--no-color', sha],
      { cwd: ROOT_DIR, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }
    );
    const chunks = rawDiff.split(/^diff --git /m).slice(1);
    for (const chunk of chunks) {
      const headerEnd = chunk.indexOf('\n');
      const header = headerEnd >= 0 ? chunk.slice(0, headerEnd) : chunk;
      const bMatch = header.match(/ b\/(.+)$/);
      const filePath = bMatch ? bMatch[1].trim() : '';
      if (!filePath) continue;
      if (/(\.png|\.jpg|\.jpeg|\.webp|\.ico|\.keystore|\.jar|\.apk)$/i.test(filePath)) {
        byFile.set(filePath, '[binary asset modified]');
        continue;
      }
      const hunkIdx = chunk.indexOf('\n@@');
      const body = hunkIdx >= 0 ? chunk.slice(hunkIdx + 1) : '';
      if (body) {
        byFile.set(filePath, trimPatchText(body));
      }
    }
  } catch (_) {}
  return byFile;
}

function collectGitCommitsLocal() {
  try {
    const logOut = execFileSync(
      'git',
      [
        'log',
        `-n`,
        String(MAX_COMMITS),
        '--no-merges',
        '--numstat',
        '--format=__COMMIT__%x1f%H%x1f%an%x1f%aI%x1f%s',
      ],
      { cwd: ROOT_DIR, encoding: 'utf8', maxBuffer: 6 * 1024 * 1024 }
    );
    const commits = [];
    const blocks = logOut.split('__COMMIT__\x1f').slice(1);
    blocks.forEach((block, idx) => {
      const lines = block.split('\n');
      const meta = (lines[0] || '').split('\x1f');
      const sha = (meta[0] || '').trim();
      const author = (meta[1] || 'ABsUP').trim();
      const date = (meta[2] || '').trim();
      const message = (meta[3] || '').trim();
      if (!sha) return;

      const patchMap = idx < MAX_DIFF_COMMITS ? extractCommitPatchByFile(sha) : new Map();
      const files = [];
      let totalAdditions = 0;
      let totalDeletions = 0;

      for (let i = 1; i < lines.length; i += 1) {
        const line = lines[i].trim();
        if (!line) continue;
        const parts = line.split('\t');
        if (parts.length < 3) continue;
        const add = parts[0] === '-' ? 0 : (Number(parts[0]) || 0);
        const del = parts[1] === '-' ? 0 : (Number(parts[1]) || 0);
        const filePath = parts.slice(2).join('\t').trim();
        totalAdditions += add;
        totalDeletions += del;
        files.push({
          path: filePath,
          status: add > 0 && del === 0 ? 'added' : del > 0 && add === 0 ? 'removed' : 'modified',
          additions: add,
          deletions: del,
          patch: patchMap.get(filePath) || '',
        });
      }

      commits.push({
        sha,
        shortSha: sha.slice(0, 7),
        author,
        date,
        message,
        url: `https://github.com/${REPO_OWNER}/${REPO_NAME}/commit/${sha}`,
        filesCount: files.length,
        totalAdditions,
        totalDeletions,
        files: files.slice(0, 24),
      });
    });
    return commits;
  } catch (_) {
    return [];
  }
}

async function fetchGitHubCommitsFallback() {
  try {
    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'ADMxTV-ChangeLogSync/1.0',
    };
    if (process.env.GITHUB_TOKEN) {
      headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    }
    const res = await fetch(`https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/commits?per_page=25`, { headers });
    if (!res.ok) return [];
    const list = await res.json();
    if (!Array.isArray(list)) return [];
    return list.map((c) => {
      const sha = String(c.sha || '');
      const commitObj = c.commit || {};
      const authorObj = commitObj.author || {};
      return {
        sha,
        shortSha: sha.slice(0, 7),
        author: (c.author && c.author.login) || authorObj.name || 'ABsUP',
        date: authorObj.date || new Date().toISOString(),
        message: String(commitObj.message || '').split('\n')[0],
        url: c.html_url || `https://github.com/${REPO_OWNER}/${REPO_NAME}/commit/${sha}`,
        filesCount: 0,
        totalAdditions: 0,
        totalDeletions: 0,
        files: [],
      };
    });
  } catch (_) {
    return [];
  }
}

async function fetchWorkflowRuns() {
  try {
    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'ADMxTV-ChangeLogSync/1.0',
    };
    if (process.env.GITHUB_TOKEN) {
      headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    }
    const res = await fetch(`https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/actions/runs?per_page=20`, { headers });
    if (!res.ok) return [];
    const json = await res.json();
    const runs = Array.isArray(json.workflow_runs) ? json.workflow_runs : [];
    return runs.map((r) => ({
      id: r.id,
      name: r.name || 'Workflow',
      displayTitle: r.display_title || r.name || 'Workflow run',
      event: r.event || 'push',
      status: r.status || 'completed',
      conclusion: r.conclusion || (r.status === 'completed' ? 'success' : 'in_progress'),
      branch: r.head_branch || 'AB',
      headSha: String(r.head_sha || '').slice(0, 7),
      actor: (r.actor && r.actor.login) || 'ABsUP',
      createdAt: r.created_at,
      updatedAt: r.updated_at || r.created_at,
      url: r.html_url || `https://github.com/${REPO_OWNER}/${REPO_NAME}/actions`,
    }));
  } catch (_) {
    return [];
  }
}

function buildSiteBaseline() {
  const items = [];
  WATCHED_SITE_TARGETS.forEach((target) => {
    const absPath = path.join(PUBLIC_DIR, target.rel);
    if (!fs.existsSync(absPath)) return;
    try {
      const buf = fs.readFileSync(absPath);
      const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
      items.push({
        route: target.route,
        rel: target.rel,
        bytes: buf.length,
        sha256Prefix: hash,
      });
    } catch (_) {}
  });
  return items;
}

function computeProbeTransitions(prevPayload, statusData, streamData) {
  const prevTransitions = Array.isArray(prevPayload && prevPayload.probeTransitions)
    ? prevPayload.probeTransitions.slice(-45)
    : [];
  const nextTransitions = [...prevTransitions];
  const nowIso = new Date().toISOString();

  const prevState = (prevPayload && prevPayload.snapshotBaseline) || {};
  const prevEndpoints = prevState.endpoints || {};
  const currentEndpoints = {};

  if (statusData && Array.isArray(statusData.endpoints)) {
    statusData.endpoints.forEach((ep) => {
      if (!ep || !ep.id) return;
      currentEndpoints[ep.id] = {
        status: ep.status,
        latencyMs: Number(ep.latencyMs) || 0,
        httpCode: ep.httpCode || 0,
      };
      const old = prevEndpoints[ep.id];
      if (old && old.status && old.status !== ep.status) {
        nextTransitions.push({
          id: `probe_${ep.id}_${Date.now()}`,
          kind: 'endpoint_status',
          severity: ep.status === 'up' ? 'success' : ep.status === 'degraded' ? 'warning' : 'critical',
          target: ep.name || ep.id,
          detail: `Status switched ${String(old.status).toUpperCase()} -> ${String(ep.status).toUpperCase()} (${ep.latencyMs}ms, HTTP ${ep.httpCode})`,
          timestamp: statusData.generatedAt || nowIso,
        });
      }
    });
  }

  const prevStream = prevState.streamSummary || null;
  const currStream = streamData && streamData.summary ? streamData.summary : null;
  if (prevStream && currStream) {
    const changed =
      prevStream.live !== currStream.live ||
      prevStream.offline !== currStream.offline ||
      prevStream.maintenance !== currStream.maintenance ||
      prevStream.total !== currStream.total;
    if (changed) {
      nextTransitions.push({
        id: `stream_sum_${Date.now()}`,
        kind: 'stream_health',
        severity: currStream.offline > prevStream.offline ? 'warning' : 'info',
        target: 'Playlist Health Probe',
        detail: `Live: ${currStream.live} (was ${prevStream.live}), Maintenance: ${currStream.maintenance}, Offline: ${currStream.offline}`,
        timestamp: streamData.generatedAt || nowIso,
      });
    }
  }

  return {
    probeTransitions: nextTransitions.slice(-50),
    snapshotBaseline: {
      endpoints: currentEndpoints,
      streamSummary: currStream,
    },
  };
}

async function main() {
  const outFile = parseOutArg();
  const prevPayload = safeReadJson(DEFAULT_OUT_FILE, {});
  const statusData = safeReadJson(STATUS_FILE, null);
  const streamData = safeReadJson(STREAM_STATUS_FILE, null);

  let commits = collectGitCommitsLocal();
  if (commits.length === 0) {
    commits = await fetchGitHubCommitsFallback();
  }

  const workflowRuns = await fetchWorkflowRuns();
  const siteBaseline = buildSiteBaseline();
  const { probeTransitions, snapshotBaseline } = computeProbeTransitions(prevPayload, statusData, streamData);

  const payload = {
    generatedAt: new Date().toISOString(),
    repo: `${REPO_OWNER}/${REPO_NAME}`,
    branch: process.env.GITHUB_REF_NAME || 'AB',
    syncedBy: '@ABsUP',
    commits,
    workflowRuns: workflowRuns.length > 0 ? workflowRuns : (Array.isArray(prevPayload.workflowRuns) ? prevPayload.workflowRuns : []),
    probeTransitions,
    snapshotBaseline,
    siteBaseline,
  };

  const jsonOut = `${JSON.stringify(payload, null, 2)}\n`;
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, jsonOut, 'utf8');

  if (outFile === DEFAULT_OUT_FILE && fs.existsSync(path.resolve(ROOT_DIR, 'app', 'src', 'main', 'assets', 'web'))) {
    fs.mkdirSync(path.dirname(ANDROID_OUT_FILE), { recursive: true });
    fs.writeFileSync(ANDROID_OUT_FILE, jsonOut, 'utf8');
  }

  console.log(
    `Updated ${outFile}: commits=${payload.commits.length}, workflowRuns=${payload.workflowRuns.length}, transitions=${payload.probeTransitions.length}, baselineFiles=${payload.siteBaseline.length}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
