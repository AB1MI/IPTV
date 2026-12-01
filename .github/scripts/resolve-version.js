const { execSync } = require('child_process');

function parseVersionTag(tag) {
  const m = String(tag || '').trim().match(/^v(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const rawPatch = m[3];
  const patch = Number(rawPatch);
  return { major, minor, patch, rawPatch };
}

function nextVersionTag(latestTag) {
  const parsed = parseVersionTag(latestTag);
  if (!parsed) return 'v1.1.01';
  const { major, minor, patch } = parsed;
  if (patch >= 9) {
    return `v${major}.${minor + 1}.0`;
  }
  const nextPatch = patch + 1;
  return `v${major}.${minor}.0${nextPatch}`;
}

function toSemver(tag) {
  const parsed = parseVersionTag(tag);
  if (!parsed) {
    return String(tag || '1.1.1').replace(/^v/, '');
  }
  return `${parsed.major}.${parsed.minor}.${parsed.patch}`;
}

function compareTags(a, b) {
  const pa = parseVersionTag(a);
  const pb = parseVersionTag(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  return pa.patch - pb.patch;
}

function getLatestRepoTag() {
  try {
    const out = execSync("git tag --list 'v*'", { encoding: 'utf8' });
    const tags = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => parseVersionTag(s) !== null)
      .sort(compareTags);
    return tags.length > 0 ? tags[tags.length - 1] : null;
  } catch {
    return null;
  }
}

function resolveReleaseMetadata(inputTag, eventName, refName, overrideTitle) {
  let tag;
  if (eventName === 'workflow_dispatch') {
    const cleanInput = String(inputTag || 'auto').trim();
    if (!cleanInput || cleanInput.toLowerCase() === 'auto') {
      const latest = getLatestRepoTag();
      if (!latest || compareTags(latest, 'v1.1.01') < 0) {
        tag = 'v1.1.01';
      } else {
        tag = nextVersionTag(latest);
      }
    } else {
      tag = cleanInput.startsWith('v') ? cleanInput : `v${cleanInput}`;
    }
  } else {
    tag = refName || 'v1.1.01';
  }

  const semver = toSemver(tag);
  const cleanTitle = String(overrideTitle || '').trim();
  const title = !cleanTitle || cleanTitle.toLowerCase() === 'auto'
    ? `Livefy IPTV ${tag}`
    : cleanTitle;

  return { tag, semver, title };
}

if (require.main === module) {
  if (process.argv.includes('--self-test')) {
    const seq = [
      ['v1.1.0', 'v1.1.01'],
      ['v1.1.01', 'v1.1.02'],
      ['v1.1.02', 'v1.1.03'],
      ['v1.1.08', 'v1.1.09'],
      ['v1.1.09', 'v1.2.0'],
      ['v1.2.0', 'v1.2.01'],
      ['v1.2.09', 'v1.3.0']
    ];
    for (const [input, expected] of seq) {
      const actual = nextVersionTag(input);
      if (actual !== expected) {
        throw new Error(`Expected next(${input}) === ${expected}, got ${actual}`);
      }
    }
    if (toSemver('v1.1.01') !== '1.1.1' || toSemver('v1.2.0') !== '1.2.0') {
      throw new Error('SemVer conversion check failed');
    }
    console.log('Version resolver self-test passed!');
  } else {
    const meta = resolveReleaseMetadata(
      process.env.INPUT_TAG_NAME,
      process.env.GITHUB_EVENT_NAME,
      process.env.GITHUB_REF_NAME,
      process.env.INPUT_RELEASE_NAME
    );
    console.log(JSON.stringify(meta));
  }
}

module.exports = { parseVersionTag, nextVersionTag, toSemver, compareTags, resolveReleaseMetadata };
