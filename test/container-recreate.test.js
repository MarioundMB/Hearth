'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRecreateOptions } = require('../lib/container-recreate');

// Trimmed `docker inspect` of a container created by Compose with a custom
// command, a GPU, a device, extra caps, a healthcheck and a static IP.
function fixture() {
  return {
    Id: 'abcdef1234567890',
    Name: '/jellyfin',
    Image: 'sha256:old',
    Config: {
      Hostname: 'abcdef123456',
      Image: 'jellyfin/jellyfin:latest',
      User: '1000:1000',
      WorkingDir: '/srv',
      Entrypoint: ['/init'],
      Cmd: ['--ffmpeg', '/usr/lib/ffmpeg'],
      Env: ['PATH=/usr/local/sbin:/usr/bin', 'JELLYFIN_VERSION=10.8', 'TZ=Europe/Berlin'],
      Labels: { 'org.opencontainers.image.version': '10.8', 'com.docker.compose.project': 'media' },
      ExposedPorts: { '8096/tcp': {} },
      Healthcheck: { Test: ['CMD', 'curl', '-f', 'http://localhost:8096'], Interval: 30e9 },
      StopSignal: 'SIGTERM',
    },
    HostConfig: {
      Binds: ['/srv/media:/media:ro'],
      PortBindings: { '8096/tcp': [{ HostIp: '', HostPort: '8096' }] },
      RestartPolicy: { Name: 'unless-stopped', MaximumRetryCount: 0 },
      NetworkMode: 'media_default',
      Privileged: false,
      CapAdd: ['SYS_ADMIN'],
      Devices: [{ PathOnHost: '/dev/dri', PathInContainer: '/dev/dri', CgroupPermissions: 'rwm' }],
      DeviceRequests: [{ Driver: 'nvidia', Count: -1, Capabilities: [['gpu']] }],
      ExtraHosts: ['host.docker.internal:host-gateway'],
      ShmSize: 268435456,
      Links: null,
    },
    Mounts: [
      { Type: 'bind', Source: '/srv/media', Destination: '/media', RW: false },
      { Type: 'volume', Name: 'media_config', Source: '/var/lib/docker/volumes/media_config/_data', Destination: '/config', RW: true },
    ],
    NetworkSettings: {
      Networks: {
        media_default: { Aliases: ['jellyfin', 'abcdef123456'], IPAMConfig: { IPv4Address: '172.30.0.10' } },
      },
    },
  };
}

// Config of the image the container was created from (before the update).
const oldImageConfig = {
  Entrypoint: ['/init'],
  Cmd: null,
  User: '',
  WorkingDir: '',
  Env: ['PATH=/usr/local/sbin:/usr/bin', 'JELLYFIN_VERSION=10.8'],
  Labels: { 'org.opencontainers.image.version': '10.8' },
  ExposedPorts: { '8096/tcp': {} },
  Healthcheck: null,
};

test('recreate keeps the custom command, user and working directory', () => {
  const o = buildRecreateOptions(fixture(), oldImageConfig);
  assert.deepEqual(o.Cmd, ['--ffmpeg', '/usr/lib/ffmpeg']);
  assert.equal(o.User, '1000:1000');
  assert.equal(o.WorkingDir, '/srv');
  assert.deepEqual(o.Healthcheck?.Test, ['CMD', 'curl', '-f', 'http://localhost:8096']);
});

test('recreate keeps devices, GPUs, capabilities and extra hosts', () => {
  const o = buildRecreateOptions(fixture(), oldImageConfig);
  assert.deepEqual(o.HostConfig.CapAdd, ['SYS_ADMIN']);
  assert.equal(o.HostConfig.Devices?.[0]?.PathOnHost, '/dev/dri');
  assert.equal(o.HostConfig.DeviceRequests?.[0]?.Driver, 'nvidia');
  assert.deepEqual(o.HostConfig.ExtraHosts, ['host.docker.internal:host-gateway']);
  assert.equal(o.HostConfig.ShmSize, 268435456);
});

test('recreate keeps mounts exactly once (no Binds + Mounts duplicates)', () => {
  const o = buildRecreateOptions(fixture(), oldImageConfig);
  assert.equal(o.HostConfig.Binds, undefined);
  assert.deepEqual(o.HostConfig.Mounts.map((m) => m.Target).sort(), ['/config', '/media']);
});

test('recreate does not pin the old image ENV and labels onto the new image', () => {
  const o = buildRecreateOptions(fixture(), oldImageConfig);
  assert.deepEqual(o.Env, ['TZ=Europe/Berlin']);
  assert.equal(o.Labels['org.opencontainers.image.version'], undefined);
  assert.equal(o.Labels['com.docker.compose.project'], 'media');
});

test('recreate keeps the static IP and aliases of the primary network', () => {
  const o = buildRecreateOptions(fixture(), oldImageConfig);
  const ep = o.NetworkingConfig?.EndpointsConfig?.media_default;
  assert.equal(ep?.IPAMConfig?.IPv4Address, '172.30.0.10');
  assert.deepEqual(ep?.Aliases, ['jellyfin']);
});

test('recreate without the old image config keeps everything as-is', () => {
  const o = buildRecreateOptions(fixture(), null);
  assert.equal(o.Env.length, 3);
  assert.deepEqual(o.Entrypoint, ['/init']);
});
