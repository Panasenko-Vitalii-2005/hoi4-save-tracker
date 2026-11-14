/* Independently reconstruct Compose image creator evidence. Read-only local
 * Engine API only: ordinary `docker image inspect` does not request manifests.
 * Algorithm reference: docker/compose v5.5.1 and v5.6.0 images.go/build.go.
 * Their native manifest selection is identical; service hashes use the matching CLI. */
'use strict';
const http = require('node:http');
const compat = require('./release-compose-compatibility.cjs');
const { execFileSync } = require('node:child_process');
const ID = /^sha256:[a-f0-9]{64}$/;
function requireEvidence(value) {
  if (!value) throw new Error('COMPOSE_CREATOR_IMAGE_EVIDENCE');
}
function apiNumber(value) {
  requireEvidence(typeof value === 'string' && /^1\.\d+$/.test(value));
  return Number(value.slice(2));
}
function socketPath(endpoint) {
  if (
    process.platform === 'win32' &&
    /^npipe:\/\/\/\/\.\/pipe\/[A-Za-z0-9_.-]+$/.test(endpoint)
  )
    return `\\\\.\\pipe\\${endpoint.slice('npipe:////./pipe/'.length)}`;
  requireEvidence(
    typeof endpoint === 'string' &&
      /^unix:\/\/\/[A-Za-z0-9_./-]+$/.test(endpoint),
  );
  const value = endpoint.slice(7);
  requireEvidence(!value.split('/').includes('..'));
  return value;
}
function platform(os, architecture, variant = '') {
  const arch =
    { x86_64: 'amd64', aarch64: 'arm64' }[architecture] || architecture;
  // Conservative native-platform subset, not an emulation/platform matcher.
  requireEvidence(os === 'linux' && ['amd64', 'arm64'].includes(arch));
  requireEvidence(typeof variant === 'string');
  requireEvidence(
    arch === 'arm64' ? ['', 'v8'].includes(variant) : variant === '',
  );
  return `${os}/${arch}`;
}
function flatPlatform(image) {
  return platform(image.Os, image.Architecture, image.Variant || '');
}
function manifestPlatform(value) {
  requireEvidence(value && typeof value === 'object');
  return platform(value.os, value.architecture, value.variant || '');
}
function legacyVersion(version) {
  return version === '2.40.2'; // Historical verifier fixture; no wildcard version family.
}
function classicStore(info, image) {
  return (
    ['overlay2', 'vfs', 'aufs', 'btrfs', 'zfs', 'devicemapper'].includes(
      info.Driver,
    ) &&
    Array.isArray(info.DriverStatus) &&
    !JSON.stringify(info.DriverStatus).includes('containerd') &&
    !image.Descriptor
  );
}
function verifyCreatorImage(
  { version, container, image, service, daemon, compatibilityProfile, composeBinary },
  read,
) {
  const label = container.Config.Labels['com.docker.compose.image'];
  requireEvidence(ID.test(label) && ID.test(container.Image));
  requireEvidence(image && image.Id === container.Image);
  const expectedPlatform = flatPlatform(image);
  requireEvidence(
    expectedPlatform === platform(daemon.OSType, daemon.Architecture),
  );
  // Explicit platform selection remains outside the existing runtime verifier's
  // supported service subset; do not silently introduce cross-platform releases.
  requireEvidence(!service.platform);
  const recovery = compatibilityProfile === compat.RECOVERY;
  if (compatibilityProfile !== undefined) requireEvidence(recovery);
  if (recovery) {
    const p = compat.profile(compat.RECOVERY);
    requireEvidence(version === p.cliVersion && composeBinary?.path === p.composePath && composeBinary.sha256 === p.composeSha256 &&
      composeBinary.version === p.cliVersion && container.Config.Labels['com.docker.compose.version'] === p.creatorVersion);
    // The legacy producer records the index/image ID, not the runnable digest.
    // Independently require unambiguous native containerd content nonetheless.
    const evidence = read(), inspected = evidence.image;
    requireEvidence(expectedPlatform === 'linux/amd64' && evidence.apiVersion === p.directApi &&
      evidence.daemon.ID === daemon.ID && evidence.daemon.OSType === daemon.OSType &&
      evidence.daemon.Architecture === daemon.Architecture && evidence.daemon.Driver === p.storageDriver &&
      Array.isArray(evidence.daemon.DriverStatus) && JSON.stringify(evidence.daemon.DriverStatus).includes('containerd') &&
      inspected?.Id === image.Id && flatPlatform(inspected) === expectedPlatform && Array.isArray(inspected.Manifests));
    const available = inspected.Manifests.filter(m => m.Kind === 'image' && m.Available === true);
    requireEvidence(available.every(m => ID.test(m.ID) && m.Descriptor?.digest === m.ID));
    const matching = available.filter(m => {
      try { return m.ImageData && manifestPlatform(m.ImageData.Platform) === expectedPlatform; } catch { return false; }
    });
    const selected = matching.length === 1 ? matching[0] : matching.length === 0 && available.length === 1 &&
      !available[0].ImageData ? available[0] : null;
    requireEvidence(selected && (!selected.Descriptor.platform || manifestPlatform(selected.Descriptor.platform) === expectedPlatform));
    if (container.ImageManifestDescriptor) requireEvidence(container.ImageManifestDescriptor.digest === selected.ID &&
      (!container.ImageManifestDescriptor.platform || manifestPlatform(container.ImageManifestDescriptor.platform) === expectedPlatform));
  }
  if (recovery || legacyVersion(version)) {
    requireEvidence(label === image.Id);
    return;
  }
  requireEvidence(['5.5.1', '5.6.0'].includes(version));
  const evidence = read(); // Always read, even if a forged label equals .Image.
  const inspected = evidence.image;
  requireEvidence(
    evidence.daemon.ID === daemon.ID &&
      evidence.daemon.OSType === daemon.OSType &&
      evidence.daemon.Architecture === daemon.Architecture &&
      inspected.Id === image.Id &&
      flatPlatform(inspected) === expectedPlatform,
  );
  const api = apiNumber(evidence.apiVersion);
  requireEvidence(api >= 24 && api <= 56);
  let expected;
  if (inspected.Manifests?.length) {
    requireEvidence(api >= 48 && Array.isArray(inspected.Manifests));
    const available = inspected.Manifests.filter(
      (m) => m.Kind === 'image' && m.Available === true,
    );
    for (const m of available)
      requireEvidence(ID.test(m.ID) && m.Descriptor?.digest === m.ID);
    const matching = available.filter((m) => {
      const p = m.ImageData?.Platform;
      if (!p) return false;
      // Other-platform manifests are normal in multi-platform stores. Unknown
      // platform variants cannot be used as evidence for this native image.
      try {
        return manifestPlatform(p) === expectedPlatform;
      } catch {
        return false;
      }
    });
    let selected;
    if (matching.length === 1) selected = matching[0];
    else if (
      matching.length === 0 &&
      available.length === 1 &&
      !available[0].ImageData
    )
      selected = available[0]; // Compose's locally-built single-manifest fallback.
    else requireEvidence(false); // Ambiguous, unavailable or wrong platform.
    if (selected.Descriptor.platform)
      requireEvidence(
        manifestPlatform(selected.Descriptor.platform) === expectedPlatform,
      );
    expected = selected.ID;
  } else {
    requireEvidence(
      inspected.Manifests === undefined || Array.isArray(inspected.Manifests),
    );
    // API <1.48 cannot return manifests. On a newer API, require independent
    // classic-store evidence; omission on a containerd store is NOT a fallback.
    requireEvidence(api < 48 || classicStore(evidence.daemon, inspected));
    expected = inspected.Id;
  }
  requireEvidence(ID.test(expected) && label === expected);
  const descriptor = container.ImageManifestDescriptor;
  if (descriptor) {
    requireEvidence(descriptor.digest === expected);
    if (descriptor.platform)
      requireEvidence(
        manifestPlatform(descriptor.platform) === expectedPlatform,
      );
  }
}
// Bounded GETs on an already approved local Unix socket (or Windows local pipe).
// No CLI flag, HTTP proxy, registry, remote context, redirect or label controls
// the target.
async function queryLocalEngine({ endpoint, daemonId, imageId, compatibilityProfile }, daemonOnly) {
  const profile = compatibilityProfile === undefined ? null : compat.profile(compatibilityProfile);
  if (profile) requireEvidence(profile.id === compat.RECOVERY && endpoint === 'unix:///var/run/docker.sock');
  if (daemonOnly) requireEvidence(profile?.id === compat.RECOVERY);
  const socket = socketPath(endpoint);
  requireEvidence(
    typeof daemonId === 'string' && daemonId.length > 0 && (daemonOnly || ID.test(imageId)),
  );
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  function get(requestPath) {
    return new Promise((resolve, reject) => {
      const request = http.get(
        { socketPath: socket, path: requestPath, agent },
        (response) => {
          let size = 0;
          const chunks = [];
          response.on('data', (chunk) => {
            size += chunk.length;
            if (size > 8 * 1024 * 1024)
              request.destroy(new Error('bounded response'));
            else chunks.push(chunk);
          });
          response.on('error', reject);
          response.on('aborted', () => reject(new Error('incomplete response')));
          response.on('end', () => {
            try {
              requireEvidence(response.statusCode === 200);
              resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      const timeout = setTimeout(
        () => request.destroy(new Error('deadline')),
        4000,
      );
      request.on('close', () => clearTimeout(timeout));
      request.on('error', reject);
    });
  }
  try {
    const version = await get('/version');
    if (profile) requireEvidence(version.Version === profile.engineVersion && version.ApiVersion === profile.maxApi && version.MinAPIVersion === profile.minApi);
    const api = profile ? apiNumber(profile.directApi) : Math.min(apiNumber(version.ApiVersion), 56);
    requireEvidence(api >= apiNumber(version.MinAPIVersion || '1.24'));
    const prefix = `/v1.${api}`;
    const daemon = await get(`${prefix}/info`);
    requireEvidence(daemon.ID === daemonId && daemon.OSType === 'linux');
    const image = daemonOnly ? undefined : await get(
      `${prefix}/images/${imageId}/json${api >= 48 ? '?manifests=true' : ''}`,
    );
    const after = await get(`${prefix}/info`);
    requireEvidence(
      after.ID === daemon.ID &&
        after.Architecture === daemon.Architecture &&
        after.OSType === daemon.OSType,
    );
    return daemonOnly ? {apiVersion: `1.${api}`, version, daemon} : { apiVersion: `1.${api}`, daemon, image };
  } finally {
    agent.destroy();
  }
}
function queryEngine(request) { return queryLocalEngine(request, false); }
function queryDaemon(request) { return queryLocalEngine(request, true); }
function readDaemonEvidence(manifest, env) {
  try {
    return JSON.parse(execFileSync(process.execPath, [__filename, '--read-local-daemon'], {
      input: JSON.stringify({...manifest.docker, compatibilityProfile: manifest.compatibilityProfile}),
      encoding: 'utf8', env, timeout: 15000, maxBuffer: 16 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    })).daemon;
  } catch { throw new Error('COMPOSE_CREATOR_IMAGE_EVIDENCE'); }
}
function readImageEvidence(manifest, imageId, env) {
  try {
    return JSON.parse(
      execFileSync(process.execPath, [__filename, '--read-local-engine'], {
        input: JSON.stringify({
          endpoint: manifest.docker.endpoint,
          daemonId: manifest.docker.daemonId,
          imageId,
          ...(manifest.compatibilityProfile ? {compatibilityProfile: manifest.compatibilityProfile} : {}),
        }),
        encoding: 'utf8',
        env,
        timeout: 20000,
        maxBuffer: 16 * 1024 * 1024,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      }),
    );
  } catch {
    throw new Error('COMPOSE_CREATOR_IMAGE_EVIDENCE');
  }
}
module.exports = {
  verifyCreatorImage,
  readImageEvidence,
  queryEngine,
  queryDaemon,
  readDaemonEvidence,
  socketPath,
};
if (require.main === module) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    input += chunk;
    if (input.length > 4096) process.exit(1);
  });
  process.stdin.on('end', async () => {
    try {
      requireEvidence(
        process.argv.length === 3 && ['--read-local-engine', '--read-local-daemon'].includes(process.argv[2]),
      );
      process.stdout.write(
        JSON.stringify(await (process.argv[2] === '--read-local-daemon' ? queryDaemon : queryEngine)(JSON.parse(input))),
      );
    } catch {
      process.stderr.write('COMPOSE_CREATOR_IMAGE_EVIDENCE\n');
      process.exitCode = 1;
    }
  });
}
