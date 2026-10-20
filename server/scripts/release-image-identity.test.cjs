'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { fixture, image } = require('./release-test-fixture.cjs');
const {
  createTool,
  sanitizedEnvironment,
} = require('./verify-release-plan.cjs');
const {
  verifyCreatorImage,
  queryEngine,
  socketPath,
} = require('./release-image-identity.cjs');

// Synthetic Engine responses with the IDs reported by the operator. These are
// regression fixtures, NOT a claim that the inaccessible VM was inspected.
const approved =
  'sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402';
const runnable =
  'sha256:2c752226d477b4a886378baa95b9af252be59301b725fdb0b7e15208131505a8';
const linux = { os: 'linux', architecture: 'amd64' };
function manifest(ID = runnable, p = linux) {
  return {
    ID,
    Kind: 'image',
    Available: true,
    Descriptor: { digest: ID },
    ImageData: { Platform: p },
  };
}
function data() {
  const daemon = {
    ID: 'isolated-daemon',
    OSType: 'linux',
    Architecture: 'amd64',
    Driver: 'overlayfs',
    DriverStatus: [['driver-type', 'io.containerd.snapshotter.v1']],
  };
  const inspected = {
    Id: approved,
    Os: 'linux',
    Architecture: 'amd64',
    Manifests: [manifest()],
  };
  return {
    input: {
      version: '5.6.0',
      container: {
        Image: approved,
        Config: { Labels: { 'com.docker.compose.image': runnable } },
      },
      image: { ...inspected },
      service: {},
      daemon,
    },
    evidence: {
      apiVersion: '1.56',
      daemon: { ...daemon },
      image: structuredClone(inspected),
    },
  };
}
function verify(d) {
  return verifyCreatorImage(d.input, () => d.evidence);
}
test('Compose 5.6.0 reconstructs platform-specific manifest identity, not .Image or registry index', () => {
  const d = data();
  d.evidence.image.RepoDigests = [
    `example.invalid/image@${image('registry-index')}`,
  ];
  d.evidence.image.Manifests.push({
    ID: image('attestation'),
    Kind: 'attestation',
    Available: true,
  });
  d.evidence.image.Manifests.push(
    manifest(image('arm64'), { os: 'linux', architecture: 'arm64' }),
  );
  verify(d);
});
test('legacy Compose creator uses independently approved image ID without manifest lookup', () => {
  const d = data();
  d.input.version = '2.40.2';
  d.input.container.Config.Labels['com.docker.compose.image'] = approved;
  verifyCreatorImage(d.input, () =>
    assert.fail('legacy must not request manifests'),
  );
  d.input.container.Config.Labels['com.docker.compose.image'] = runnable;
  assert.throws(() => verify(d), /COMPOSE_CREATOR_IMAGE_EVIDENCE/);
});
test('native arm64/v8 manifest and daemon architecture aliases are independently checked', () => {
  const d = data();
  d.input.daemon.Architecture = d.evidence.daemon.Architecture = 'aarch64';
  d.input.image.Architecture = d.evidence.image.Architecture = 'arm64';
  d.evidence.image.Variant = 'v8';
  d.evidence.image.Manifests[0].ImageData.Platform = {
    os: 'linux',
    architecture: 'arm64',
    variant: 'v8',
  };
  verify(d);
});
test('Compose 5.6.0 on independently verified classic store supports image-ID identity', () => {
  const d = data();
  d.input.container.Config.Labels['com.docker.compose.image'] = approved;
  d.evidence.daemon.Driver = 'overlay2';
  d.evidence.daemon.DriverStatus = [['Backing Filesystem', 'extfs']];
  delete d.evidence.image.Manifests;
  verify(d);
});
test('Compose 5.6.0 supports pre-1.48 API fallback only with independently inspected approved ID', () => {
  const d = data();
  d.evidence.apiVersion = '1.47';
  delete d.evidence.image.Manifests;
  d.input.container.Config.Labels['com.docker.compose.image'] = approved;
  verify(d);
});
test('single available locally-built image without ImageData uses verified flat native platform', () => {
  const d = data();
  delete d.evidence.image.Manifests[0].ImageData;
  verify(d);
});
test('optional container manifest descriptor must agree with independently inspected runnable manifest', () => {
  const d = data();
  d.input.container.ImageManifestDescriptor = {
    digest: runnable,
    platform: linux,
  };
  verify(d);
});
for (const [name, change] of [
  [
    'actual container image mismatch',
    (d) => {
      d.input.container.Image = image('wrong-container-image');
    },
  ],
  [
    'forged valid sha256 label',
    (d) => {
      d.input.container.Config.Labels['com.docker.compose.image'] =
        image('forged');
    },
  ],
  [
    'forged plain-image-ID downgrade on manifest store',
    (d) => {
      d.input.container.Config.Labels['com.docker.compose.image'] = approved;
    },
  ],
  [
    'incorrect manifest digest',
    (d) => {
      d.evidence.image.Manifests[0] = manifest(image('other-manifest'));
    },
  ],
  [
    'inconsistent manifest descriptor',
    (d) => {
      d.evidence.image.Manifests[0].Descriptor.digest = image('other');
    },
  ],
  [
    'inconsistent manifest platform descriptor',
    (d) => {
      d.evidence.image.Manifests[0].Descriptor.platform = {
        os: 'linux',
        architecture: 'arm64',
      };
    },
  ],
  [
    'wrong platform',
    (d) => {
      d.evidence.image.Manifests[0].ImageData.Platform.architecture = 'arm64';
    },
  ],
  [
    'unsupported platform variant',
    (d) => {
      d.evidence.image.Manifests[0].ImageData.Platform.variant = 'v3';
    },
  ],
  [
    'unavailable runnable manifest',
    (d) => {
      d.evidence.image.Manifests[0].Available = false;
    },
  ],
  [
    'attestation is not runnable identity',
    (d) => {
      d.evidence.image.Manifests[0].Kind = 'attestation';
    },
  ],
  [
    'ambiguous native manifests',
    (d) => {
      d.evidence.image.Manifests.push(manifest(image('second-native')));
    },
  ],
  [
    'missing manifest evidence on containerd store',
    (d) => {
      delete d.evidence.image.Manifests;
    },
  ],
  [
    'empty manifest evidence on containerd store',
    (d) => {
      d.evidence.image.Manifests = [];
    },
  ],
  [
    'malformed manifest evidence',
    (d) => {
      d.evidence.image.Manifests = {};
    },
  ],
  [
    'unknown store is not legacy fallback',
    (d) => {
      delete d.evidence.image.Manifests;
      d.evidence.daemon.Driver = 'unknown';
    },
  ],
  [
    'missing creator label',
    (d) => {
      delete d.input.container.Config.Labels['com.docker.compose.image'];
    },
  ],
  [
    'invalid creator label',
    (d) => {
      d.input.container.Config.Labels['com.docker.compose.image'] =
        'sha256:123';
    },
  ],
  [
    'API returns another image ID',
    (d) => {
      d.evidence.image.Id = image('other-image');
    },
  ],
  [
    'API returns another daemon',
    (d) => {
      d.evidence.daemon.ID = 'other-daemon';
    },
  ],
  [
    'API flat platform disagrees',
    (d) => {
      d.evidence.image.Architecture = 'arm64';
    },
  ],
  [
    'container manifest descriptor disagrees',
    (d) => {
      d.input.container.ImageManifestDescriptor = { digest: image('wrong') };
    },
  ],
  [
    'container platform descriptor disagrees',
    (d) => {
      d.input.container.ImageManifestDescriptor = {
        digest: runnable,
        platform: { os: 'linux', architecture: 'arm64' },
      };
    },
  ],
  [
    'unreviewed creator algorithm',
    (d) => {
      d.input.version = '5.7.0';
    },
  ],
  [
    'unvalidated API representation',
    (d) => {
      d.evidence.apiVersion = '1.57';
    },
  ],
  [
    'unapproved explicit platform',
    (d) => {
      d.input.service.platform = 'linux/arm64';
    },
  ],
])
  test(`creator evidence rejects ${name}`, () => {
    const d = data();
    change(d);
    assert.throws(() => verify(d), /COMPOSE_CREATOR_IMAGE_EVIDENCE/);
  });
test('manifest lookup failure is not silently converted to legacy fallback', () => {
  const d = data();
  assert.throws(
    () =>
      verifyCreatorImage(d.input, () => {
        throw new Error('socket unavailable');
      }),
    /socket unavailable/,
  );
});
test('full release planning accepts genuine 5.6.0 evidence and queries approved immutable ID only', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  f.containers.backend.Config.Labels['com.docker.compose.version'] = '5.6.0';
  f.containers.backend.Config.Labels['com.docker.compose.image'] = runnable;
  const reads = [];
  const tool = createTool({
    docker: (m, args, timeout, input) =>
      args[0] === 'compose' && args[1] === 'version'
        ? '5.6.0'
        : f.docker(m, args, timeout, input),
    imageEvidence: (m, id) => {
      reads.push(id);
      return {
        apiVersion: '1.56',
        daemon: {
          ID: m.docker.daemonId,
          OSType: 'linux',
          Architecture: 'amd64',
        },
        image: {
          Id: id,
          Os: 'linux',
          Architecture: 'amd64',
          Manifests: [manifest()],
        },
      };
    },
  });
  assert.equal(tool.plan(f.manifest).outcome, 'PLAN');
  assert.deepEqual(reads, [f.manifest.images.backend.previousImageId]);
  assert.equal(
    f.calls.some((args) => args.includes('up')),
    false,
  );
  // A fresh approved runtime fingerprint must not bless a forged creator label.
  f.containers.backend.Config.Labels['com.docker.compose.image'] =
    image('forged');
  assert.throws(() => tool.plan(f.manifest), {
    code: 'COMPOSE_CREATOR_EVIDENCE',
  });
});
test('identity-affecting ambient Docker API/platform variables are stripped', () => {
  for (const key of ['DOCKER_API_VERSION', 'DOCKER_DEFAULT_PLATFORM']) {
    const old = process.env[key];
    process.env[key] = 'unapproved';
    try {
      assert.equal(sanitizedEnvironment()[key], undefined);
    } finally {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    }
  }
});
test('Compose 5.6.0 preserves activation, no-op and fenced rollback checks', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const digest = (id) => image(`runnable:${id}`);
  const setCreator = () => {
    const c = f.containers.backend;
    c.Config.Labels['com.docker.compose.version'] = '5.6.0';
    c.Config.Labels['com.docker.compose.image'] = digest(c.Image);
  };
  setCreator();
  const tool = createTool({
    locks: (_m, op) => op(),
    docker: (m, args, timeout, input) => {
      if (args[0] === 'compose' && args[1] === 'version') return '5.6.0';
      const result = f.docker(m, args, timeout, input);
      if (args.includes('up')) setCreator();
      return result;
    },
    imageEvidence: (m, id) => ({
      apiVersion: '1.56',
      daemon: { ID: m.docker.daemonId, OSType: 'linux', Architecture: 'amd64' },
      image: {
        Id: id,
        Os: 'linux',
        Architecture: 'amd64',
        Manifests: [manifest(digest(id))],
      },
    }),
  });
  assert.equal(
    tool.activate(f.manifest, tool.plan(f.manifest).token).outcome,
    'ACTIVATED',
  );
  assert.equal(
    tool.activate(f.manifest, tool.plan(f.manifest).token).outcome,
    'NO_OP',
  );
  assert.equal(tool.rollback(f.manifest).outcome, 'ROLLED_BACK');
  assert.equal(
    f.containers.backend.Image,
    f.manifest.images.backend.previousImageId,
  );
});
test('Engine reader rejects remote endpoints and traversal before opening a connection', async () => {
  for (const endpoint of [
    'tcp://127.0.0.1:2375',
    'http://example.invalid',
    'unix:///tmp/../docker.sock',
    'npipe:////remote/pipe/docker_engine',
  ]) {
    assert.throws(() => socketPath(endpoint));
    await assert.rejects(
      queryEngine({ endpoint, daemonId: 'fixture', imageId: approved }),
    );
  }
});
async function engineServer(t, respond) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hoi4-engine-evidence-'));
  const socket =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\hoi4-engine-evidence-${process.pid}`
      : path.join(root, 'engine.sock');
  const requests = [];
  const server = http.createServer((q, s) => {
    requests.push([q.method, q.url]);
    s.setHeader('Content-Type', 'application/json');
    respond(q, s, requests);
  });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmdirSync(root);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socket, resolve);
  });
  const endpoint =
    process.platform === 'win32'
      ? `npipe:////./pipe/hoi4-engine-evidence-${process.pid}`
      : `unix://${socket}`;
  return {
    requests,
    target: {
      endpoint,
      daemonId: 'isolated-daemon',
      imageId: approved,
    },
  };
}
function normalResponse(
  q,
  s,
  version = { ApiVersion: '1.56', MinAPIVersion: '1.44' },
) {
  s.end(
    JSON.stringify(
      q.url === '/version'
        ? version
        : q.url.endsWith('/info')
          ? data().evidence.daemon
          : data().evidence.image,
    ),
  );
}
test('Engine reader uses bounded read-only local API and requests manifests of approved ID', async (t) => {
  const { target, requests } = await engineServer(t, (q, s) =>
    normalResponse(q, s),
  );
  const result = await queryEngine(target);
  assert.equal(result.image.Id, approved);
  assert.deepEqual(requests, [
    ['GET', '/version'],
    ['GET', '/v1.56/info'],
    ['GET', `/v1.56/images/${approved}/json?manifests=true`],
    ['GET', '/v1.56/info'],
  ]);
});
test('Engine reader honors older negotiated APIs without inventing manifest data', async (t) => {
  const { target, requests } = await engineServer(t, (q, s) =>
    normalResponse(q, s, { ApiVersion: '1.47', MinAPIVersion: '1.24' }),
  );
  const result = await queryEngine(target);
  assert.equal(result.apiVersion, '1.47');
  assert(requests.some(([, url]) => url === `/v1.47/images/${approved}/json`));
});
for (const mode of [
  'HTTP failure',
  'malformed JSON',
  'wrong daemon',
  'daemon changes during inspection',
  'unsupported minimum API',
  'oversized response',
])
  test(`Engine reader fails closed on ${mode}`, async (t) => {
    const { target } = await engineServer(t, (q, s, requests) => {
      if (mode === 'HTTP failure') {
        s.statusCode = 403;
        s.end('{}');
      } else if (mode === 'malformed JSON') s.end('not JSON');
      else if (mode === 'oversized response')
        s.end('x'.repeat(8 * 1024 * 1024 + 1));
      else if (mode === 'unsupported minimum API')
        normalResponse(q, s, { ApiVersion: '1.57', MinAPIVersion: '1.57' });
      else if (
        q.url.endsWith('/info') &&
        (mode === 'wrong daemon' || requests.length === 4)
      )
        s.end(
          JSON.stringify({ ...data().evidence.daemon, ID: 'other-daemon' }),
        );
      else normalResponse(q, s);
    });
    await assert.rejects(queryEngine(target));
  });
test('Engine evidence worker uses synthetic local Engine and sanitizes failures', async (t) => {
  const { target } = await engineServer(t, (q, s) => normalResponse(q, s));
  async function worker(input) {
    const child = spawn(
      process.execPath,
      [
        path.join(__dirname, 'release-image-identity.cjs'),
        '--read-local-engine',
      ],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: sanitizedEnvironment(),
        windowsHide: true,
      },
    );
    let stdout = '',
      stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.stdin.end(JSON.stringify(input));
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    return { code, stdout, stderr };
  }
  const success = await worker(target);
  assert.equal(success.code, 0);
  assert.equal(JSON.parse(success.stdout).image.Id, approved);
  const failure = await worker({ ...target, daemonId: 'wrong-daemon' });
  assert.equal(failure.code, 1);
  assert.equal(failure.stdout, '');
  assert.equal(failure.stderr, 'COMPOSE_CREATOR_IMAGE_EVIDENCE\n');
});
