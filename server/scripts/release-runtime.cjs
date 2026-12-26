/* Conservative, inspectable subset for image-only application releases.
 * Compose-only intent additionally requires the creator's service hash/version.
 * Unsupported settings fail closed; this is not a general Compose translator. */
'use strict';
const SERVICE_FIELDS = new Set([
  'image',
  'build',
  'environment',
  'command',
  'entrypoint',
  'working_dir',
  'user',
  'healthcheck',
  'stop_signal',
  'stop_grace_period',
  'expose',
  'ports',
  'networks',
  'volumes',
  'depends_on',
  'restart',
  'logging',
  'labels',
  'container_name',
  'hostname',
  'domainname',
  'read_only',
  'init',
  'privileged',
  'tty',
  'stdin_open',
]);
function environment(values, check) {
  const result = {};
  for (const item of values || []) {
    const at = item.indexOf('=');
    check(
      at > 0 && !Object.hasOwn(result, item.slice(0, at)),
      'RUNTIME_ENVIRONMENT',
    );
    result[item.slice(0, at)] = item.slice(at + 1);
  }
  return result;
}
function duration(value, check) {
  if (value === undefined) return undefined;
  check(typeof value === 'string', 'UNVERIFIABLE_RUNTIME_SETTING');
  let total = 0,
    rest = value;
  const units = {
    ns: 1,
    us: 1000,
    µs: 1000,
    ms: 1e6,
    s: 1e9,
    m: 60e9,
    h: 3600e9,
  };
  while (rest) {
    const match = /^(\d+(?:\.\d+)?)(ns|us|µs|ms|s|m|h)/.exec(rest);
    check(match, 'UNVERIFIABLE_RUNTIME_SETTING');
    total += Number(match[1]) * units[match[2]];
    rest = rest.slice(match[0].length);
  }
  check(Number.isSafeInteger(total), 'UNVERIFIABLE_RUNTIME_SETTING');
  return total;
}
function effectiveHealth(image, service, check) {
  const result = structuredClone(image.Healthcheck || {});
  const spec = service.healthcheck;
  if (spec?.disable) return { Test: ['NONE'] };
  for (const [key, field] of Object.entries({
    test: 'Test',
    interval: 'Interval',
    timeout: 'Timeout',
    retries: 'Retries',
    start_period: 'StartPeriod',
    start_interval: 'StartInterval',
  }))
    if (spec?.[key] !== undefined)
      result[field] =
        key === 'test' || key === 'retries'
          ? spec[key]
          : duration(spec[key], check);
  for (const key of Object.keys(spec || {}))
    check(
      [
        'disable',
        'test',
        'interval',
        'timeout',
        'retries',
        'start_period',
        'start_interval',
      ].includes(key),
      'UNVERIFIABLE_RUNTIME_SETTING',
    );
  return result;
}
function verifyRuntimeService(
  name,
  service,
  container,
  image,
  compose,
  helpers,
) {
  const { check, equal, scopedDependencies, verifyConfiguredAliases } = helpers;
  check(
    Object.keys(service).every((k) => SERVICE_FIELDS.has(k)),
    'UNVERIFIABLE_RUNTIME_SETTING',
  );
  check(container.Image === image.Id, 'RUNTIME_IMAGE_DRIFT');
  const config = container.Config,
    host = container.HostConfig,
    base = image.Config || {};
  const env = environment(base.Env, check);
  for (const [key, value] of Object.entries(service.environment || {})) {
    check(value !== null, 'AMBIENT_SERVICE_ENVIRONMENT');
    env[key] = String(value);
  }
  equal(environment(config.Env, check), env, 'BASELINE_RUNTIME_ENVIRONMENT');
  for (const [field, override, fallback] of [
    ['Cmd', 'command', []],
    ['Entrypoint', 'entrypoint', []],
    ['WorkingDir', 'working_dir', ''],
    ['User', 'user', ''],
    ['StopSignal', 'stop_signal', 'SIGTERM'],
  ]) {
    const expected =
      service[override] != null
        ? service[override]
        : field === 'Cmd' && service.entrypoint != null
          ? []
          : (base[field] ?? fallback);
    if (field === 'Cmd' || field === 'Entrypoint')
      check(
        Array.isArray(expected) || expected === null,
        'UNVERIFIABLE_RUNTIME_SETTING',
      );
    equal(
      config[field] ?? fallback,
      expected ?? fallback,
      'BASELINE_RUNTIME_COMMAND',
    );
  }
  equal(
    config.Healthcheck || {},
    effectiveHealth(base, service, check),
    'BASELINE_RUNTIME_HEALTHCHECK',
  );
  if (service.stop_grace_period !== undefined)
    equal(
      config.StopTimeout,
      duration(service.stop_grace_period, check) / 1e9,
      'BASELINE_RUNTIME_STOP_TIMEOUT',
    );
  else
    check(
      config.StopTimeout == null ||
        config.StopTimeout === (base.StopTimeout ?? 10),
      'BASELINE_RUNTIME_STOP_TIMEOUT',
    );
  for (const [field, key] of [
    ['Tty', 'tty'],
    ['OpenStdin', 'stdin_open'],
  ])
    equal(
      Boolean(config[field]),
      Boolean(service[key]),
      'BASELINE_RUNTIME_FLAGS',
    );
  if (service.hostname !== undefined)
    equal(config.Hostname, service.hostname, 'BASELINE_RUNTIME_HOSTNAME');
  else
    check(
      !config.Hostname || config.Hostname === container.Id.slice(0, 12),
      'BASELINE_RUNTIME_HOSTNAME',
    );
  equal(
    config.Domainname || '',
    service.domainname || '',
    'BASELINE_RUNTIME_HOSTNAME',
  );
  if (service.container_name !== undefined)
    equal(
      container.Name,
      `/${service.container_name}`,
      'BASELINE_RUNTIME_NAME',
    );
  const exposed = new Set(Object.keys(base.ExposedPorts || {}));
  for (const p of service.expose || [])
    exposed.add(String(p).includes('/') ? String(p) : `${p}/tcp`);
  equal(
    Object.keys(config.ExposedPorts || {}).sort(),
    [...exposed].sort(),
    'BASELINE_RUNTIME_EXPOSE',
  );
  // No host publishing is permitted for application services.
  check(!service.ports?.length, 'PUBLIC_PORT_CHANGE');
  equal(host.PortBindings || {}, {}, 'BASELINE_RUNTIME_PORTS');
  const mounted = container.Mounts || [],
    specs = service.volumes || [];
  check(mounted.length === specs.length, 'BASELINE_RUNTIME_MOUNTS');
  for (const spec of specs) {
    check(
      Object.keys(spec).every((k) =>
        ['type', 'source', 'target', 'read_only', 'bind', 'volume'].includes(k),
      ),
      'UNVERIFIABLE_RUNTIME_SETTING',
    );
    const actual = mounted.find((v) => v.Destination === spec.target);
    check(
      actual && actual.Type === spec.type && actual.RW === !spec.read_only,
      'BASELINE_RUNTIME_MOUNTS',
    );
    if (spec.type === 'bind') {
      check(
        Object.keys(spec.bind || {}).every((k) =>
          ['propagation', 'create_host_path'].includes(k),
        ),
        'UNVERIFIABLE_RUNTIME_SETTING',
      );
      equal(actual.Source, spec.source, 'BASELINE_RUNTIME_MOUNTS');
      equal(
        actual.Propagation,
        spec.bind?.propagation || 'rprivate',
        'BASELINE_RUNTIME_MOUNTS',
      );
    } else if (spec.type === 'volume') {
      check(
        spec.source && !Object.keys(spec.volume || {}).length,
        'UNVERIFIABLE_RUNTIME_SETTING',
      );
      equal(
        actual.Name,
        compose.volumes?.[spec.source]?.name,
        'BASELINE_RUNTIME_MOUNTS',
      );
    } else check(false, 'UNVERIFIABLE_RUNTIME_SETTING');
  }
  // Anonymous image volumes would be newly allocated by recreation, not retained.
  for (const target of Object.keys(base.Volumes || {}))
    check(
      specs.some((s) => s.target === target),
      'UNVERIFIABLE_IMAGE_VOLUME',
    );
  const attachments = container.NetworkSettings.Networks;
  check(
    Object.keys(service.networks).some(
      (n) => host.NetworkMode === compose.networks[n].name,
    ),
    'BASELINE_RUNTIME_NETWORK_MODE',
  );
  for (const [network, settings] of Object.entries(service.networks)) {
    check(
      Object.keys(settings || {}).every((k) => k === 'aliases'),
      'UNVERIFIABLE_RUNTIME_SETTING',
    );
    const actual = attachments[compose.networks[network].name];
    check(actual, 'BASELINE_RUNTIME_NETWORK');
    const aliases = new Set(
      [
        name,
        container.Name?.slice(1),
        config.Hostname,
        ...(settings?.aliases || []),
      ].filter(Boolean),
    );
    if (container.State.Running || verifyConfiguredAliases) {
      check(
        (actual.Aliases || []).every((a) => aliases.has(a)),
        'BASELINE_RUNTIME_ALIAS',
      );
      check(
        (settings?.aliases || []).every((a) => actual.Aliases?.includes(a)),
        'BASELINE_RUNTIME_ALIAS',
      );
    }
    check(
      !actual.IPAMConfig || Object.values(actual.IPAMConfig).every((v) => !v),
      'UNVERIFIABLE_RUNTIME_SETTING',
    );
  }
  const defaults = {
    Privileged: Boolean(service.privileged),
    ReadonlyRootfs: Boolean(service.read_only),
    PublishAllPorts: false,
    AutoRemove: false,
    Init: Boolean(service.init),
    CapAdd: [],
    CapDrop: [],
    SecurityOpt: [],
    Devices: [],
    DeviceRequests: [],
    DeviceCgroupRules: [],
    VolumesFrom: [],
    Links: [],
    ExtraHosts: [],
    GroupAdd: [],
    Dns: [],
    DnsOptions: [],
    DnsSearch: [],
    Sysctls: {},
    Memory: 0,
    MemorySwap: 0,
    MemoryReservation: 0,
    NanoCpus: 0,
    CpuShares: 0,
    CpuQuota: 0,
    CpuPeriod: 0,
    CpusetCpus: '',
    CpusetMems: '',
    CgroupParent: '',
    CpuRealtimePeriod: 0,
    CpuRealtimeRuntime: 0,
    BlkioWeight: 0,
    BlkioWeightDevice: [],
    BlkioDeviceReadBps: [],
    BlkioDeviceWriteBps: [],
    BlkioDeviceReadIOps: [],
    BlkioDeviceWriteIOps: [],
    PidMode: '',
    UTSMode: '',
    UsernsMode: '',
    OomKillDisable: false,
    OomScoreAdj: 0,
    CpuCount: 0,
    CpuPercent: 0,
    IOMaximumIOps: 0,
    IOMaximumBandwidth: 0,
    ContainerIDFile: '',
    VolumeDriver: '',
    Tmpfs: {},
  };
  check(!service.privileged, 'UNVERIFIABLE_RUNTIME_SETTING');
  for (const [field, expected] of Object.entries(defaults))
    equal(
      host[field] ?? (typeof expected === 'boolean' ? false : expected),
      expected,
      'BASELINE_RUNTIME_HOST_CONFIG',
    );
  check(
    host.IpcMode === undefined || host.IpcMode === 'private',
    'BASELINE_RUNTIME_HOST_CONFIG',
  );
  check(
    host.CgroupnsMode === undefined || host.CgroupnsMode === 'private',
    'BASELINE_RUNTIME_HOST_CONFIG',
  );
  check(
    host.PidsLimit == null && !host.Ulimits?.length,
    'UNVERIFIABLE_DAEMON_DEFAULT',
  );
  check(
    host.MemorySwappiness == null &&
      (!host.Runtime || host.Runtime === 'runc') &&
      (!host.ShmSize || host.ShmSize === 67108864) &&
      !host.Isolation,
    'UNVERIFIABLE_DAEMON_DEFAULT',
  );
  if (service.logging)
    equal(
      host.LogConfig,
      { Type: service.logging.driver, Config: service.logging.options || {} },
      'BASELINE_RUNTIME_LOGGING',
    );
  else
    check(
      ['json-file', 'local', ''].includes(host.LogConfig?.Type || '') &&
        !Object.keys(host.LogConfig?.Config || {}).length,
      'UNVERIFIABLE_DAEMON_DEFAULT',
    );
  const restart = (service.restart || 'no').split(':');
  equal(
    host.RestartPolicy || { Name: 'no', MaximumRetryCount: 0 },
    { Name: restart[0], MaximumRetryCount: Number(restart[1] || 0) },
    'BASELINE_RUNTIME_RESTART',
  );
  const expectedLabels = {};
  for (const [label, value] of Object.entries({
    ...base.Labels,
    ...service.labels,
  })) {
    check(!label.startsWith('com.docker.compose.'), 'RESERVED_COMPOSE_LABEL');
    expectedLabels[label] = String(value);
  }
  equal(
    Object.fromEntries(
      Object.entries(config.Labels || {}).filter(
        ([key]) => !key.startsWith('com.docker.compose.'),
      ),
    ),
    expectedLabels,
    'BASELINE_RUNTIME_LABELS',
  );
  const dependencies = Object.entries(service.depends_on || {})
    .map(
      ([dep, value]) =>
        `${dep}:${value.condition || 'service_started'}:${Boolean(value.restart)}`,
    )
    .sort();
  const dependencyLabel = config.Labels?.['com.docker.compose.depends_on'];
  if (scopedDependencies) {
    // Compose 5.5.1 writes a present, empty label for single-service --no-deps.
    check(dependencyLabel === '', 'BASELINE_RUNTIME_DEPENDENCIES');
  } else {
    equal(
      (dependencyLabel || '').split(',').filter(Boolean).sort(),
      dependencies,
      'BASELINE_RUNTIME_DEPENDENCIES',
    );
  }
  for (const [dep, value] of Object.entries(service.depends_on || {})) {
    check(
      Object.keys(value).every((k) =>
        ['condition', 'restart', 'required'].includes(k),
      ),
      'UNVERIFIABLE_RUNTIME_SETTING',
    );
    check(
      compose.services[dep] && value.required !== false,
      'UNVERIFIABLE_RUNTIME_SETTING',
    );
  }
}
module.exports = { verifyRuntimeService, effectiveHealth };
