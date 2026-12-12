'use strict';

// Builds the docker createContainer() options used to recreate a container
// on a new image (manual update and scheduled auto-update share this).
//
// Up to v1.5.64 only Env, Labels, ports, mounts, restart policy, privileged
// and network mode were carried over: a container's custom command,
// entrypoint, user, devices, GPUs, capabilities, extra hosts, healthcheck,
// static IP and so on were silently dropped on every update. Now the full
// HostConfig is reused and Config fields are carried over — except values
// that merely came from the OLD image (its ENV, labels, default command),
// which must not be pinned onto the new image.

const sameJson = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// Config fields copied when they differ from the old image's defaults.
const IMAGE_DEFAULT_FIELDS = ['Cmd', 'Entrypoint', 'User', 'WorkingDir', 'Healthcheck', 'StopSignal'];
// Config fields that belong to the container only.
const CONTAINER_FIELDS = ['Domainname', 'Tty', 'OpenStdin', 'StdinOnce', 'AttachStdin', 'AttachStdout', 'AttachStderr', 'StopTimeout'];

function buildRecreateOptions(info, oldImageConfig) {
  const name = info.Name.replace(/^\//, '');
  const shortId = String(info.Id || '').slice(0, 12);
  const cc = info.Config || {};
  const img = oldImageConfig || null;

  const opts = { Image: cc.Image, name };

  // Hostname defaults to the short container id; only keep a real one.
  if (cc.Hostname && cc.Hostname !== shortId) opts.Hostname = cc.Hostname;

  for (const f of CONTAINER_FIELDS) if (cc[f] !== undefined) opts[f] = cc[f];
  for (const f of IMAGE_DEFAULT_FIELDS) {
    if (cc[f] === undefined || cc[f] === null || cc[f] === '') continue;
    if (img && sameJson(cc[f], img[f])) continue; // came from the old image
    opts[f] = cc[f];
  }

  const imgEnv = new Set(img?.Env || []);
  opts.Env = (cc.Env || []).filter((e) => !imgEnv.has(e));

  const imgLabels = img?.Labels || {};
  opts.Labels = {};
  for (const [k, v] of Object.entries(cc.Labels || {})) {
    if (img && imgLabels[k] === v) continue;
    opts.Labels[k] = v;
  }

  const hc = { ...(info.HostConfig || {}) };
  const exposed = {};
  for (const key of Object.keys(cc.ExposedPorts || {})) {
    if (!img || !(img.ExposedPorts || {})[key]) exposed[key] = {};
  }
  for (const key of Object.keys(hc.PortBindings || {})) exposed[key] = {};
  opts.ExposedPorts = exposed;

  // HostConfig.Binds misses Compose long-form mounts, and anonymous volumes
  // appear in neither — info.Mounts is the normalized view of all of them.
  // Use it as the only source (Binds + Mounts for the same target would
  // make Docker refuse with "Duplicate mount point").
  hc.Mounts = (info.Mounts || []).map((m) => {
    const mount = {
      Type:     m.Type,
      Source:   m.Type === 'volume' ? m.Name : m.Source,
      Target:   m.Destination,
      ReadOnly: !m.RW,
    };
    if (m.Type === 'bind' && m.Propagation) mount.BindOptions = { Propagation: m.Propagation };
    return mount;
  });
  delete hc.Binds;
  // Legacy links come back from inspect as "/a:/b/alias", which create rejects.
  delete hc.Links;
  hc.RestartPolicy = hc.RestartPolicy || { Name: 'unless-stopped' };
  hc.NetworkMode = hc.NetworkMode || 'bridge';
  hc.Privileged = !!hc.Privileged;
  opts.HostConfig = hc;

  // Primary network: keep static IP and aliases. Extra networks are
  // reconnected after create (only one network can be given at create time).
  const primary = info.NetworkSettings?.Networks?.[hc.NetworkMode];
  if (primary && !/^(host|none|container:)/.test(hc.NetworkMode)) {
    const ep = {};
    const aliases = (primary.Aliases || []).filter((a) => a !== shortId && a !== info.Id);
    if (aliases.length) ep.Aliases = aliases;
    if (primary.IPAMConfig && Object.keys(primary.IPAMConfig).length) ep.IPAMConfig = primary.IPAMConfig;
    if (Object.keys(ep).length) opts.NetworkingConfig = { EndpointsConfig: { [hc.NetworkMode]: ep } };
  }

  return opts;
}

module.exports = { buildRecreateOptions };
