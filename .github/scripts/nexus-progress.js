#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const TELEMETRY_START = '<!-- NEXUS_TELEMETRY_START -->';
const TELEMETRY_END = '<!-- NEXUS_TELEMETRY_END -->';

const STAGES = [
  {
    key: 'meta',
    label: '🧠 NEXUS CORE',
    short: 'Core',
    target: 'Version & Release Init',
    defaultSec: 18,
    floorWeight: 35,
    parallel: false,
  },
  {
    key: 'web',
    label: '🌐 WEB MATRIX',
    short: 'Web',
    target: 'Web Suite · ZIP',
    defaultSec: 15,
    floorWeight: 35,
    parallel: true,
  },
  {
    key: 'android',
    label: '🤖 ANDROID MATRIX',
    short: 'Android',
    target: 'APK · AAB · XAPK',
    defaultSec: 135,
    floorWeight: 40,
    parallel: true,
  },
  {
    key: 'desktop_win',
    label: '🖥️ DESKTOP · Windows',
    short: 'Windows',
    target: 'Setup & Portable .exe',
    defaultSec: 145,
    floorWeight: 40,
    parallel: true,
  },
  {
    key: 'desktop_linux',
    label: '🖥️ DESKTOP · Linux',
    short: 'Linux',
    target: 'AppImage · .deb',
    defaultSec: 100,
    floorWeight: 40,
    parallel: true,
  },
  {
    key: 'desktop_mac',
    label: '🖥️ DESKTOP · macOS',
    short: 'macOS',
    target: 'Universal .dmg · .zip',
    defaultSec: 200,
    floorWeight: 40,
    parallel: true,
  },
  {
    key: 'ios',
    label: '📱 iOS MATRIX',
    short: 'iOS',
    target: 'Unsigned .ipa',
    defaultSec: 240,
    floorWeight: 45,
    parallel: true,
  },
];

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const PULSE_FRAMES = ['▰▱▱▱▱', '▰▰▱▱▱', '▰▰▰▱▱', '▱▰▰▰▱', '▱▱▰▰▰', '▱▱▱▰▰', '▱▱▱▱▰', '▱▱▱▱▱'];

function parseArgs(argv) {
  const args = {};
  for (const raw of argv.slice(2)) {
    if (!raw.startsWith('--')) continue;
    const eq = raw.indexOf('=');
    if (eq === -1) {
      args[raw.slice(2)] = true;
    } else {
      args[raw.slice(2, eq)] = raw.slice(eq + 1);
    }
  }
  return args;
}

function classifyJob(name) {
  const n = String(name || '');
  if (/LIVE TELEMETRY|MISSION CONTROL|Release Summary/i.test(n)) {
    return null;
  }
  if (/NEXUS CORE|Resolve Version/i.test(n)) return 'meta';
  if (/WEB MATRIX|Web Suite/i.test(n)) return 'web';
  if (/ANDROID MATRIX|Build & Release Android/i.test(n)) return 'android';
  if (/(DESKTOP|Build & Release Desktop).*Windows/i.test(n)) return 'desktop_win';
  if (/(DESKTOP|Build & Release Desktop).*Linux/i.test(n)) return 'desktop_linux';
  if (/(DESKTOP|Build & Release Desktop).*macOS/i.test(n)) return 'desktop_mac';
  if (/iOS MATRIX|Build & Release iOS/i.test(n)) return 'ios';
  return null;
}

function formatDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return `${m}m ${rem}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function formatClockBoth(ms) {
  const d = new Date(ms);
  const pad = (v) => String(v).padStart(2, '0');
  const utc = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  const bdtDate = new Date(ms + 6 * 3600 * 1000);
  const bdt = `${pad(bdtDate.getUTCHours())}:${pad(bdtDate.getUTCMinutes())}`;
  return `${utc} UTC / ${bdt} BDT`;
}

function renderBar(pct, width = 20) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const filled = Math.round((clamped / 100) * width);
  const empty = Math.max(0, width - filled);
  return `[${'█'.repeat(filled)}${'░'.repeat(empty)}]`;
}

function median(values) {
  if (!values || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function getSvgUrls(env = process.env) {
  const repo = env.GITHUB_REPOSITORY || 'ADMsHUB/IPTV';
  const sha = env.GITHUB_SHA || 'AB';
  const base = `https://raw.githubusercontent.com/${repo}/${sha}/.github/assets`;
  return {
    liveRadar: `${base}/nexus-live-radar.svg`,
    scanline: `${base}/nexus-scanline.svg`,
    completeBadge: `${base}/nexus-complete-badge.svg`,
  };
}

async function ghApi(endpoint, token, options = {}) {
  const url = endpoint.startsWith('http') ? endpoint : `https://api.github.com${endpoint}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'ADMxTV-NexusTelemetry/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(options.headers || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 9000);
  try {
    const res = await fetch(url, {
      method: options.method || 'GET',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, status: res.status, data: null };
    }
    const text = await res.text();
    return { ok: true, status: res.status, data: text ? JSON.parse(text) : null };
  } catch {
    return { ok: false, status: 0, data: null };
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchBaselineEstimates(repo, runId, token) {
  const baselines = {};
  for (const stage of STAGES) {
    baselines[stage.key] = stage.defaultSec;
  }
  if (!repo || !runId || !token) return baselines;

  try {
    const runRes = await ghApi(`/repos/${repo}/actions/runs/${runId}`, token);
    const workflowId = runRes.ok && runRes.data ? runRes.data.workflow_id : null;
    if (!workflowId) return baselines;

    const histRes = await ghApi(
      `/repos/${repo}/actions/workflows/${workflowId}/runs?status=completed&per_page=8`,
      token
    );
    const runs = (histRes.ok && histRes.data && Array.isArray(histRes.data.workflow_runs))
      ? histRes.data.workflow_runs.filter((r) => String(r.id) !== String(runId) && r.conclusion === 'success').slice(0, 5)
      : [];

    const samples = {};
    for (const stage of STAGES) samples[stage.key] = [];

    await Promise.all(
      runs.map(async (r) => {
        const jobsRes = await ghApi(`/repos/${repo}/actions/runs/${r.id}/jobs?per_page=30`, token);
        if (!jobsRes.ok || !jobsRes.data || !Array.isArray(jobsRes.data.jobs)) return;
        for (const job of jobsRes.data.jobs) {
          const key = classifyJob(job.name);
          if (!key || !job.started_at || !job.completed_at) continue;
          const dur = (Date.parse(job.completed_at) - Date.parse(job.started_at)) / 1000;
          if (dur >= 5 && dur <= 3600) {
            samples[key].push(Math.round(dur));
          }
        }
      })
    );

    for (const stage of STAGES) {
      const med = median(samples[stage.key]);
      if (med && med >= 5) {
        baselines[stage.key] = med;
      }
    }
  } catch {
    // Fallback cleanly to calibrated defaults
  }

  return baselines;
}

function computeProgress(jobs, baselines, nowMs = Date.now(), selfOverride = null) {
  const mapped = {};
  for (const job of jobs || []) {
    const key = classifyJob(job.name);
    if (!key) continue;
    mapped[key] = job;
  }

  if (selfOverride && selfOverride.key) {
    const existing = mapped[selfOverride.key] || {};
    const startedAt = selfOverride.startedAt || existing.started_at || new Date(nowMs - 5000).toISOString();
    mapped[selfOverride.key] = {
      ...existing,
      name: existing.name || selfOverride.key,
      status: 'completed',
      conclusion: selfOverride.status || 'success',
      started_at: startedAt,
      completed_at: new Date(nowMs).toISOString(),
    };
  }

  let totalWeight = 0;
  let completedWeight = 0;
  let completedCount = 0;
  let failedCount = 0;
  let runningCount = 0;
  let queuedCount = 0;
  let metaRemaining = 0;
  let maxParallelRemaining = 0;
  let minStartMs = null;

  const stageStates = STAGES.map((stage) => {
    const job = mapped[stage.key];
    const expectedSec = Math.max(10, Number(baselines[stage.key]) || stage.defaultSec);
    const weight = stage.floorWeight + expectedSec;
    totalWeight += weight;

    let status = 'queued';
    let conclusion = null;
    let elapsedSec = 0;
    let fraction = 0;
    let remainingSec = expectedSec;
    let htmlUrl = job && job.html_url ? job.html_url : null;

    if (job) {
      const startMs = job.started_at ? Date.parse(job.started_at) : null;
      const endMs = job.completed_at ? Date.parse(job.completed_at) : null;
      if (startMs && !Number.isNaN(startMs)) {
        minStartMs = minStartMs === null ? startMs : Math.min(minStartMs, startMs);
      }

      if (job.status === 'completed') {
        status = 'completed';
        conclusion = job.conclusion || 'success';
        fraction = 1.0;
        remainingSec = 0;
        elapsedSec = startMs && endMs ? Math.max(1, Math.round((endMs - startMs) / 1000)) : expectedSec;
        completedCount += 1;
        if (conclusion === 'failure') failedCount += 1;
      } else if (job.status === 'in_progress') {
        status = 'in_progress';
        elapsedSec = startMs ? Math.max(1, Math.round((nowMs - startMs) / 1000)) : 5;
        fraction = Math.min(0.95, elapsedSec / expectedSec);
        remainingSec = elapsedSec < expectedSec ? Math.max(5, Math.round(expectedSec - elapsedSec)) : 18;
        runningCount += 1;
      } else {
        status = job.status || 'queued';
        queuedCount += 1;
      }
    } else {
      queuedCount += 1;
    }

    completedWeight += weight * fraction;

    if (status !== 'completed') {
      if (stage.key === 'meta') {
        metaRemaining = remainingSec;
      } else {
        maxParallelRemaining = Math.max(maxParallelRemaining, remainingSec);
      }
    }

    return {
      ...stage,
      status,
      conclusion,
      expectedSec,
      elapsedSec,
      remainingSec,
      stagePct: Math.round(fraction * 100),
      htmlUrl,
    };
  });

  const allBuildsDone = completedCount === STAGES.length;
  let overallPct = totalWeight > 0 ? Math.round((completedWeight / totalWeight) * 100) : 0;
  if (!allBuildsDone && overallPct >= 100) {
    overallPct = 99;
  }
  if (allBuildsDone) {
    overallPct = 100;
  }

  let etaSec = 0;
  if (!allBuildsDone) {
    const metaStage = stageStates.find((s) => s.key === 'meta');
    if (metaStage && metaStage.status !== 'completed') {
      etaSec = metaRemaining + maxParallelRemaining + 10;
    } else {
      etaSec = maxParallelRemaining + 10;
    }
  }

  const totalElapsedSec = minStartMs ? Math.max(0, Math.round((nowMs - minStartMs) / 1000)) : 0;

  return {
    nowMs,
    overallPct,
    etaSec,
    etaText: allBuildsDone ? '0s (Complete)' : `~${formatDuration(etaSec)}`,
    estimatedFinishClock: allBuildsDone ? formatClockBoth(nowMs) : formatClockBoth(nowMs + etaSec * 1000),
    totalElapsedSec,
    completedCount,
    totalStages: STAGES.length,
    failedCount,
    runningCount,
    queuedCount,
    allBuildsDone,
    stages: stageStates,
  };
}

function statusEmoji(stage) {
  if (stage.status === 'completed') {
    if (stage.conclusion === 'success') return '🟢';
    if (stage.conclusion === 'failure') return '🔴';
    if (stage.conclusion === 'cancelled') return '⚪';
    if (stage.conclusion === 'skipped') return '⏭️';
    return '🟡';
  }
  if (stage.status === 'in_progress') return '🔄';
  return '⏳';
}

function statusLabel(stage) {
  if (stage.status === 'completed') {
    const map = {
      success: 'ONLINE · SUCCESS',
      failure: 'CRITICAL · FAILED',
      cancelled: 'ABORTED · CANCELLED',
      skipped: 'BYPASSED · SKIPPED',
    };
    return map[stage.conclusion] || String(stage.conclusion || 'DONE').toUpperCase();
  }
  if (stage.status === 'in_progress') {
    return `BUILDING · ${stage.stagePct}%`;
  }
  return 'QUEUED';
}

function stripTelemetryBlock(body) {
  const text = String(body || '');
  const escapedStart = TELEMETRY_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedEnd = TELEMETRY_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`${escapedStart}[\\s\\S]*?${escapedEnd}\\s*`, 'g');
  return text.replace(re, '').trim();
}

function upsertTelemetryBlock(body, block) {
  const clean = stripTelemetryBlock(body);
  if (!block) return clean;
  return clean ? `${block}\n\n${clean}` : block;
}

function buildReleaseTelemetryMarkdown(progress, tag, runUrl, svgUrls) {
  const bar = renderBar(progress.overallPct, 22);
  const rows = progress.stages
    .map((s) => {
      const timeCol = s.status === 'completed'
        ? formatDuration(s.elapsedSec)
        : s.status === 'in_progress'
          ? `${formatDuration(s.elapsedSec)} elapsed (~${formatDuration(s.remainingSec)} left)`
          : `~${formatDuration(s.expectedSec)} est.`;
      return `| ${s.label} | ${statusEmoji(s)} ${statusLabel(s)} | ${timeCol} |`;
    })
    .join('\n');

  return [
    TELEMETRY_START,
    `<p align="center"><img src="${svgUrls.liveRadar}" alt="NEXUS Live Telemetry" /></p>`,
    '',
    `> **🛸 NEXUS LIVE BUILD TELEMETRY (\`${tag || 'release'}\`)** — **${progress.overallPct}% Complete** (\`${progress.completedCount}/${progress.totalStages}\` modules) · **ETA:** \`${progress.etaText}\` (est. ${progress.estimatedFinishClock})`,
    '>',
    `> \`${bar} ${progress.overallPct}%\` · [Inspect Live Run](${runUrl})`,
    '',
    '| MODULE | LIVE STATE | TIMING / ETA |',
    '|:--|:--|:--|',
    rows,
    '',
    '<sub>⚡ Assets appear below automatically as each platform completes. This live banner clears once all builds finish.</sub>',
    TELEMETRY_END,
  ].join('\n');
}

function appendStepSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) {
    process.stdout.write(`${markdown}\n`);
    return;
  }
  fs.appendFileSync(summaryPath, `${markdown}\n`, 'utf8');
}

function renderJobCardMarkdown(progress, selfStageKey, tag) {
  const svgUrls = getSvgUrls();
  const selfStage = progress.stages.find((s) => s.key === selfStageKey);
  const banner = progress.allBuildsDone ? svgUrls.completeBadge : svgUrls.liveRadar;
  const bar = renderBar(progress.overallPct, 22);

  const stageLines = progress.stages
    .map((s) => {
      const timing = s.status === 'completed'
        ? formatDuration(s.elapsedSec)
        : s.status === 'in_progress'
          ? `${formatDuration(s.elapsedSec)} / ~${formatDuration(s.expectedSec)}`
          : `~${formatDuration(s.expectedSec)}`;
      return `| ${s.label} | ${statusEmoji(s)} \`${statusLabel(s)}\` | \`${timing}\` |`;
    })
    .join('\n');

  return [
    `### ${selfStage ? selfStage.label : '🛰️ NEXUS TELEMETRY'} — Module Checkpoint`,
    '',
    `<p align="center"><img src="${banner}" alt="NEXUS Telemetry" /></p>`,
    '',
    `- **Release:** \`${tag || 'n/a'}\``,
    selfStage ? `- **Module Duration:** \`${formatDuration(selfStage.elapsedSec)}\` (${statusEmoji(selfStage)} \`${statusLabel(selfStage)}\`)` : '',
    `- **Overall Pipeline Progress:** \`${bar} ${progress.overallPct}%\` (**${progress.completedCount}/${progress.totalStages}** modules complete)`,
    `- **Estimated Time Remaining (ETA):** \`${progress.etaText}\` *(est. finish: ${progress.estimatedFinishClock})*`,
    '',
    '| MODULE | STATUS | DURATION / EST |',
    '|:--|:--|:--:|',
    stageLines,
    '',
    `<p align="center"><img src="${svgUrls.scanline}" alt="" /></p>`,
    '',
  ]
    .filter(Boolean)
    .join('\n');
}

function renderFinalReportMarkdown(progress, meta, assets, resultsMap) {
  const svgUrls = getSvgUrls();
  const anyFailure = progress.failedCount > 0 || Object.values(resultsMap).some((v) => v === 'failure');
  const anyCancelled = Object.values(resultsMap).some((v) => v === 'cancelled');
  const anySkipped = Object.values(resultsMap).some((v) => v === 'skipped');

  let overallHeadline = '🟢 ALL SYSTEMS NOMINAL · 100% VERIFIED';
  if (anyFailure) {
    overallHeadline = '🔴 SYSTEM ALERT · ONE OR MORE BUILDS FAILED';
  } else if (anyCancelled) {
    overallHeadline = '⚪ SEQUENCE INTERRUPTED · BUILD CANCELLED';
  } else if (anySkipped) {
    overallHeadline = '🟡 PARTIAL DEPLOYMENT · MODULE SKIPPED';
  }

  const rows = progress.stages
    .map((s) => {
      const pct = s.status === 'completed' ? '100%' : `${s.stagePct}%`;
      const dur = s.elapsedSec > 0 ? formatDuration(s.elapsedSec) : 'n/a';
      const relBar = renderBar(s.status === 'completed' ? 100 : s.stagePct, 10);
      return `| ${s.label} | ${s.target} | ${statusEmoji(s)} **${statusLabel(s)}** | \`${dur}\` | \`${relBar} ${pct}\` |`;
    })
    .join('\n');

  const assetSection = [];
  if (meta.tag) {
    assetSection.push(`🛰️ **Release endpoint:** [OPEN ADMxTV ${meta.tag}](https://github.com/${meta.repo}/releases/tag/${meta.tag})`);
    assetSection.push('');
    assetSection.push('<details>');
    assetSection.push(`<summary>📦 EXPAND ARTIFACT MANIFEST (${assets.length} published files)</summary>`);
    assetSection.push('');
    if (assets.length > 0) {
      assetSection.push('| ARTIFACT | SIZE | DOWNLOAD |');
      assetSection.push('|:--|--:|:--:|');
      for (const a of assets) {
        const mb = `${(Number(a.size || 0) / 1048576).toFixed(2)} MB`;
        const link = a.browser_download_url ? `[Download](${a.browser_download_url})` : 'Published';
        assetSection.push(`| \`${a.name}\` | ${mb} | ${link} |`);
      }
    } else {
      assetSection.push('_No release assets are currently visible via the GitHub API._');
    }
    assetSection.push('');
    assetSection.push('</details>');
  } else {
    assetSection.push('_Release tag not resolved. Artifact endpoint is unavailable._');
  }

  const totalBar = renderBar(progress.overallPct, 24);
  const badgeImg = anyFailure ? svgUrls.scanline : svgUrls.completeBadge;

  return [
    '# 🛸 NEXUS // ADMxTV RELEASE CONTROL',
    '',
    `<p align="center"><img src="${badgeImg}" alt="NEXUS Mission Complete" /></p>`,
    '',
    '```text',
    '╔══════════════════════════════════════════════════════════════╗',
    '║             N E X U S   A I   C O R E   v 2.0              ║',
    '║         MULTI-PLATFORM PROGRESS & TELEMETRY PROTOCOL        ║',
    '╚══════════════════════════════════════════════════════════════╝',
    `  SYSTEM       : ADMxTV / ADMsHUB IPTV`,
    `  RELEASE      : ${meta.tag || 'UNRESOLVED'}`,
    `  MISSION      : ${meta.title || 'MULTI-PLATFORM RELEASE'}`,
    `  PROGRESS     : ${totalBar} ${progress.overallPct}% (${progress.completedCount}/${progress.totalStages} MODULES)`,
    `  DURATION     : ${formatDuration(progress.totalElapsedSec)}`,
    `  TRIGGER      : ${meta.eventName || 'workflow'}`,
    `  OPERATOR     : @ABsUP (via ${meta.actor || 'automation'})`,
    `  COMMIT       : ${(meta.sha || '').slice(0, 12)}`,
    '```',
    '',
    `<p align="center"><img src="${svgUrls.scanline}" alt="" /></p>`,
    '',
    '## ◈ CORE SYSTEM DIAGNOSTICS',
    '',
    `**MISSION STATUS:** ${overallHeadline}`,
    '',
    '| SYSTEM MODULE | TARGET PLATFORM | DIAGNOSTIC | DURATION | PROGRESS |',
    '|:--|:--|:--:|:--:|:--:|',
    rows,
    '',
    '## ◈ DEPLOYMENT ARCHIVE',
    '',
    ...assetSection,
    '',
    '## ◈ PROTOCOL NOTES',
    '',
    '- Platform builds execute independently in parallel right after NEXUS Core initialization and publish immediately upon completion.',
    '- Live completion percentage (`%`) and ETA are calibrated automatically against recent successful workflow runs.',
    '- All published artifacts use the `ADMxTV-<tag>-*` naming standard including Android `.apk`, `.aab`, and `.xapk`.',
    '',
    '---',
    '',
    '<sub>🧬 NEXUS AI CORE · ADMsHUB/IPTV · Engineered with @ABsUP</sub>',
  ].join('\n');
}

async function patchReleaseBody(repo, tag, token, transformFn) {
  if (!repo || !tag || !token) return false;
  const relRes = await ghApi(`/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, token);
  if (!relRes.ok || !relRes.data || !relRes.data.id) return false;
  const currentBody = relRes.data.body || '';
  const nextBody = transformFn(currentBody);
  if (nextBody === currentBody) return true;
  const patchRes = await ghApi(`/repos/${repo}/releases/${relRes.data.id}`, token, {
    method: 'PATCH',
    body: { body: nextBody },
  });
  return patchRes.ok;
}

async function fetchReleaseAssets(repo, tag, token) {
  if (!repo || !tag) return [];
  const relRes = await ghApi(`/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, token);
  if (!relRes.ok || !relRes.data || !Array.isArray(relRes.data.assets)) return [];
  return relRes.data.assets;
}

async function fetchRunJobs(repo, runId, token) {
  if (!repo || !runId) return [];
  const res = await ghApi(`/repos/${repo}/actions/runs/${runId}/jobs?per_page=30`, token);
  return res.ok && res.data && Array.isArray(res.data.jobs) ? res.data.jobs : [];
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runLiveTelemetry(args) {
  const repo = process.env.GITHUB_REPOSITORY;
  const runId = process.env.GITHUB_RUN_ID;
  const tag = args.tag || process.env.TAG || '';
  const actionsToken = process.env.ACTIONS_TOKEN || process.env.GH_TOKEN || '';
  const releaseToken = process.env.GH_TOKEN || process.env.ACTIONS_TOKEN || '';
  const runUrl = `https://github.com/${repo}/actions/runs/${runId}`;
  const svgUrls = getSvgUrls();

  const baselines = await fetchBaselineEstimates(repo, runId, actionsToken);
  console.log('\x1b[36m╔════════════════════════════════════════════════════════════════╗\x1b[0m');
  console.log('\x1b[36m║  🛰️  NEXUS LIVE TELEMETRY // PROGRESS & ETA STREAM ACTIVE       ║\x1b[0m');
  console.log('\x1b[36m╚════════════════════════════════════════════════════════════════╝\x1b[0m');
  console.log(`Calibrated baseline durations (sec): ${JSON.stringify(baselines)}`);

  const maxCycles = 180; // ~45 minutes at 15s intervals
  let lastPatchSig = '';
  let lastProgress = null;

  for (let tick = 0; tick < maxCycles; tick += 1) {
    const jobs = await fetchRunJobs(repo, runId, actionsToken);
    const progress = computeProgress(jobs, baselines, Date.now());
    lastProgress = progress;

    const spinner = SPINNER_FRAMES[tick % SPINNER_FRAMES.length];
    const pulse = PULSE_FRAMES[tick % PULSE_FRAMES.length];
    const bar = renderBar(progress.overallPct, 24);

    console.log('');
    console.log(
      `\x1b[32m${spinner}\x1b[0m \x1b[1mNEXUS TELEMETRY\x1b[0m ${pulse}  ` +
      `\x1b[36m${bar} ${progress.overallPct}%\x1b[0m  ` +
      `(${progress.completedCount}/${progress.totalStages} modules)  ` +
      `Elapsed: \x1b[33m${formatDuration(progress.totalElapsedSec)}\x1b[0m  ` +
      `ETA: \x1b[35m${progress.etaText}\x1b[0m [${progress.estimatedFinishClock}]`
    );

    for (const s of progress.stages) {
      const sBar = renderBar(s.status === 'completed' ? 100 : s.stagePct, 10);
      const timing = s.status === 'completed'
        ? `${formatDuration(s.elapsedSec)}`
        : s.status === 'in_progress'
          ? `${formatDuration(s.elapsedSec)} elapsed (~${formatDuration(s.remainingSec)} left)`
          : `~${formatDuration(s.expectedSec)} est`;
      console.log(`   ${statusEmoji(s)} ${s.short.padEnd(8)} ${sBar} ${String(s.stagePct).padStart(3)}% | ${statusLabel(s).padEnd(19)} | ${timing}`);
    }

    if (tag && releaseToken && !progress.allBuildsDone) {
      const sig = `${progress.completedCount}:${Math.floor(progress.overallPct / 4)}:${Math.floor(tick / 2)}`;
      if (sig !== lastPatchSig) {
        const md = buildReleaseTelemetryMarkdown(progress, tag, runUrl, svgUrls);
        await patchReleaseBody(repo, tag, releaseToken, (body) => upsertTelemetryBlock(body, md));
        lastPatchSig = sig;
      }
    }

    if (progress.allBuildsDone) {
      console.log('\n\x1b[32m✔ All 7 platform stages completed! Finalizing release notes & Mission Control...\x1b[0m');
      break;
    }

    const metaStage = progress.stages.find((s) => s.key === 'meta');
    if (metaStage && metaStage.status === 'completed' && (metaStage.conclusion === 'failure' || metaStage.conclusion === 'cancelled')) {
      console.log(`\n\x1b[31m✖ NEXUS Core (${metaStage.conclusion}) — stopping live telemetry.\x1b[0m`);
      break;
    }

    await sleep(15000);
  }

  if (tag && releaseToken) {
    await patchReleaseBody(repo, tag, releaseToken, (body) => stripTelemetryBlock(body));
  }

  if (lastProgress) {
    appendStepSummary(renderJobCardMarkdown(lastProgress, null, tag));
  }
}

async function runJobCard(args) {
  const repo = process.env.GITHUB_REPOSITORY;
  const runId = process.env.GITHUB_RUN_ID;
  const actionsToken = process.env.ACTIONS_TOKEN || process.env.GH_TOKEN || '';
  const tag = args.tag || process.env.TAG || '';
  const stageKey = args.job || process.env.NEXUS_JOB_KEY || '';
  const jobStatus = args.status || process.env.NEXUS_JOB_STATUS || 'success';
  const startedAt = args.started || process.env.NEXUS_JOB_STARTED || '';

  const [baselines, jobs] = await Promise.all([
    fetchBaselineEstimates(repo, runId, actionsToken),
    fetchRunJobs(repo, runId, actionsToken),
  ]);

  const progress = computeProgress(jobs, baselines, Date.now(), stageKey ? {
    key: stageKey,
    status: jobStatus,
    startedAt,
  } : null);

  appendStepSummary(renderJobCardMarkdown(progress, stageKey, tag));
}

async function runFinalReport(args) {
  const repo = process.env.GITHUB_REPOSITORY || 'ADMsHUB/IPTV';
  const runId = process.env.GITHUB_RUN_ID;
  const actionsToken = process.env.ACTIONS_TOKEN || process.env.GH_TOKEN || '';
  const releaseToken = process.env.GH_TOKEN || process.env.ACTIONS_TOKEN || '';
  const tag = args.tag || process.env.TAG || '';

  if (tag && releaseToken) {
    await patchReleaseBody(repo, tag, releaseToken, (body) => stripTelemetryBlock(body));
  }

  const [baselines, jobs, assets] = await Promise.all([
    fetchBaselineEstimates(repo, runId, actionsToken),
    fetchRunJobs(repo, runId, actionsToken),
    fetchReleaseAssets(repo, tag, releaseToken),
  ]);

  const progress = computeProgress(jobs, baselines, Date.now());
  const resultsMap = {
    meta: process.env.RES_META || 'success',
    web: process.env.RES_WEB || 'success',
    android: process.env.RES_ANDROID || 'success',
    desktop: process.env.RES_DESKTOP || 'success',
    ios: process.env.RES_IOS || 'success',
  };

  const md = renderFinalReportMarkdown(
    progress,
    {
      repo,
      tag,
      title: process.env.TITLE || `ADMxTV ${tag}`,
      eventName: process.env.GITHUB_EVENT_NAME || 'workflow_dispatch',
      actor: process.env.GITHUB_ACTOR || 'ABsUP',
      sha: process.env.GITHUB_SHA || '',
    },
    assets,
    resultsMap
  );

  appendStepSummary(md);
}

function runSelfTest() {
  const assert = require('assert');

  assert.strictEqual(classifyJob('🧠 01 // NEXUS CORE • Release Initialization'), 'meta');
  assert.strictEqual(classifyJob('🌐 02 // WEB MATRIX • Deployment Package'), 'web');
  assert.strictEqual(classifyJob('🤖 03 // ANDROID MATRIX • App Payloads'), 'android');
  assert.strictEqual(classifyJob('🖥️ 04 // DESKTOP MATRIX • Windows'), 'desktop_win');
  assert.strictEqual(classifyJob('🖥️ 04 // DESKTOP MATRIX • Linux'), 'desktop_linux');
  assert.strictEqual(classifyJob('🖥️ 04 // DESKTOP MATRIX • macOS'), 'desktop_mac');
  assert.strictEqual(classifyJob('📱 05 // iOS MATRIX • Mobile Payload'), 'ios');
  assert.strictEqual(classifyJob('🛰️ 06 // LIVE TELEMETRY • Progress & ETA'), null);
  assert.strictEqual(classifyJob('🛸 07 // MISSION CONTROL • Release Intelligence'), null);

  const now = Date.parse('2026-12-03T12:05:00.000Z');
  const mockJobs = [
    {
      name: '🧠 01 // NEXUS CORE • Release Initialization',
      status: 'completed',
      conclusion: 'success',
      started_at: '2026-12-03T12:00:00.000Z',
      completed_at: '2026-12-03T12:00:16.000Z',
    },
    {
      name: '🌐 02 // WEB MATRIX • Deployment Package',
      status: 'completed',
      conclusion: 'success',
      started_at: '2026-12-03T12:00:20.000Z',
      completed_at: '2026-12-03T12:00:34.000Z',
    },
    {
      name: '🤖 03 // ANDROID MATRIX • App Payloads',
      status: 'in_progress',
      started_at: '2026-12-03T12:00:20.000Z',
    },
    {
      name: '🖥️ 04 // DESKTOP MATRIX • Linux',
      status: 'completed',
      conclusion: 'success',
      started_at: '2026-12-03T12:00:20.000Z',
      completed_at: '2026-12-03T12:02:00.000Z',
    },
    {
      name: '🖥️ 04 // DESKTOP MATRIX • Windows',
      status: 'in_progress',
      started_at: '2026-12-03T12:00:20.000Z',
    },
    {
      name: '🖥️ 04 // DESKTOP MATRIX • macOS',
      status: 'queued',
    },
    {
      name: '📱 05 // iOS MATRIX • Mobile Payload',
      status: 'in_progress',
      started_at: '2026-12-03T12:01:00.000Z',
    },
  ];

  const baselines = Object.fromEntries(STAGES.map((s) => [s.key, s.defaultSec]));
  const mid = computeProgress(mockJobs, baselines, now);
  assert(mid.overallPct > 40 && mid.overallPct < 99, `Expected mid % between 40 and 99, got ${mid.overallPct}`);
  assert(mid.etaSec >= 10, `Expected positive ETA, got ${mid.etaSec}`);
  assert.strictEqual(mid.completedCount, 3);

  const doneJobs = STAGES.map((s) => ({
    name: s.label,
    status: 'completed',
    conclusion: 'success',
    started_at: '2026-12-03T12:00:00.000Z',
    completed_at: '2026-12-03T12:02:00.000Z',
  }));
  const done = computeProgress(doneJobs, baselines, now);
  assert.strictEqual(done.overallPct, 100);
  assert.strictEqual(done.etaSec, 0);
  assert.strictEqual(done.allBuildsDone, true);

  const originalBody = '# ADMxTV v1.1.03\n\n## Highlights\n- Guest Mode';
  const liveMd = buildReleaseTelemetryMarkdown(mid, 'v1.1.03', 'https://github.com/ADMsHUB/IPTV/actions/runs/1', getSvgUrls());
  const patched = upsertTelemetryBlock(originalBody, liveMd);
  assert(patched.includes(TELEMETRY_START) && patched.includes(`${mid.overallPct}% Complete`));
  const cleaned = stripTelemetryBlock(patched);
  assert.strictEqual(cleaned, originalBody);

  const jobCard = renderJobCardMarkdown(mid, 'desktop_linux', 'v1.1.03');
  assert(jobCard.includes('Overall Pipeline Progress') && jobCard.includes('Estimated Time Remaining'));

  const finalMd = renderFinalReportMarkdown(
    done,
    { repo: 'ADMsHUB/IPTV', tag: 'v1.1.03', title: 'ADMxTV v1.1.03', eventName: 'workflow_dispatch', actor: 'ABsUP', sha: '1234567890abcdef' },
    [{ name: 'ADMxTV-v1.1.03-android.apk', size: 24 * 1048576, browser_download_url: 'https://example.com/app.apk' }],
    { meta: 'success', web: 'success', android: 'success', desktop: 'success', ios: 'success' }
  );
  assert(finalMd.includes('100%') && finalMd.includes('ADMxTV-v1.1.03-android.apk'));

  console.log(`nexus-progress.js self-test passed! (mid=${mid.overallPct}%, eta=${mid.etaText})`);
}

async function main() {
  const args = parseArgs(process.argv);
  if (args['self-test']) {
    runSelfTest();
    return;
  }
  const mode = args.mode || 'job-card';
  if (mode === 'live') {
    await runLiveTelemetry(args);
  } else if (mode === 'job-card') {
    await runJobCard(args);
  } else if (mode === 'final-report') {
    await runFinalReport(args);
  } else {
    throw new Error(`Unknown mode: ${mode}`);
  }
}

if (require.main === module) {
  main().catch((err) => {
    if (process.argv.includes('--self-test')) {
      console.error(err);
      process.exit(1);
    }
    console.error('[nexus-progress] Non-fatal telemetry notice:', err && err.message ? err.message : err);
    process.exit(0);
  });
}

module.exports = {
  STAGES,
  classifyJob,
  computeProgress,
  formatDuration,
  renderBar,
  stripTelemetryBlock,
  upsertTelemetryBlock,
};
