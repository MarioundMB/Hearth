'use strict';

// Builds the docker createContainer() options used to recreate a container
// on a new image (manual update and scheduled auto-update share this).
//
// NOTE: this is the v1.5.64 behaviour, extracted verbatim from server.js.

function buildRecreateOptions(info /* , oldImageConfig */) {
  const name = info.Name.replace(/^\//, '');
  const hc = info.HostConfig;
  const cc = info.Config;
  const portBindings = hc.PortBindings || {};
  const exposedPorts = {};
  for (const key of Object.keys(portBindings)) exposedPorts[key] = {};

  // HostConfig.Binds misses Compose long-form volume mounts; rebuild from
  // the normalized info.Mounts view instead.
  const mounts = (info.Mounts || []).map((m) => ({
    Type:     m.Type,
    Source:   m.Type === 'volume' ? m.Name : m.Source,
    Target:   m.Destination,
    ReadOnly: !m.RW,
  }));

  return {
    Image: cc.Image,
    name,
    Env:   cc.Env    || [],
    Labels: cc.Labels || {},
    ExposedPorts: exposedPorts,
    HostConfig: {
      PortBindings: portBindings,
      Mounts:       mounts,
      RestartPolicy: hc.RestartPolicy || { Name: 'unless-stopped' },
      Privileged:   hc.Privileged   || false,
      NetworkMode:  hc.NetworkMode  || 'bridge',
    },
  };
}

module.exports = { buildRecreateOptions };
