'use strict';
/**
 * Docker-Netze verwalten, ohne Docker: Modell für die Oberfläche, Prüfungen
 * für Anlegen, Verbinden, Trennen und Löschen, IPv4-Rechnerei.
 */

const SYSTEM_NAMES = new Set(['bridge', 'host', 'none', 'ingress', 'docker_gwbridge']);
const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/;
const ALIAS_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/;

function httpError(status, msg) {
  const e = new Error(msg);
  e.statusCode = status;
  return e;
}

// ── IPv4 ───────────────────────────────────────────────────────────────────

function ipToInt(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || '').trim());
  if (!m) return null;
  const p = m.slice(1).map(Number);
  if (p.some((x) => x > 255)) return null;
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

function intToIp(n) {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

/** "10.1.0.0/24" → { base, bits, first, last } (base auf die Maske gekürzt) oder null. */
function parseCidr(cidr) {
  const m = /^([\d.]+)\/(\d{1,2})$/.exec(String(cidr || '').trim());
  if (!m) return null;
  const ip = ipToInt(m[1]);
  const bits = Number(m[2]);
  if (ip === null || bits > 32) return null;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  const first = (ip & mask) >>> 0;
  const last = (first + (2 ** (32 - bits)) - 1) >>> 0;
  return { base: intToIp(first), bits, first, last, ip };
}

function cidrString(c) { return `${c.base}/${c.bits}`; }

function inCidr(ip, cidr) {
  const n = typeof ip === 'number' ? ip : ipToInt(ip);
  const c = typeof cidr === 'string' ? parseCidr(cidr) : cidr;
  return n !== null && !!c && n >= c.first && n <= c.last;
}

function overlaps(a, b) {
  const x = typeof a === 'string' ? parseCidr(a) : a;
  const y = typeof b === 'string' ? parseCidr(b) : b;
  return !!x && !!y && x.first <= y.last && y.first <= x.last;
}

/** Netzmaske "255.255.255.0" → 24. */
function maskBits(mask) {
  const n = ipToInt(mask);
  if (n === null) return null;
  let bits = 0;
  for (let i = 31; i >= 0 && (n >>> i) & 1; i--) bits++;
  return bits;
}

// ── Modell ─────────────────────────────────────────────────────────────────

/**
 * Schnittstellen des Hosts aus os.networkInterfaces() (Hearth läuft im
 * Host-Netz): nur IPv4, ohne Loopback und ohne Docker-eigene Brücken.
 */
function hostInterfaces(osIfaces) {
  const out = [];
  for (const [name, addrs] of Object.entries(osIfaces || {})) {
    if (/^(lo|docker\d*|br-|veth|virbr|cni|flannel|tailscale|wg|zt)/.test(name)) continue;
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal) continue;
      const bits = a.cidr ? Number(String(a.cidr).split('/')[1]) : maskBits(a.netmask);
      const c = parseCidr(`${a.address}/${bits}`);
      if (c) out.push({ name, address: a.address, cidr: cidrString(c) });
    }
  }
  return out;
}

/** Woher kommt ein Netz? system | stack | compose | hearth | other */
function originOf(n) {
  const l = n.Labels || {};
  if (SYSTEM_NAMES.has(n.Name) || n.Driver === 'host' || n.Driver === 'null') return { kind: 'system' };
  if (l['hearth.stack']) return { kind: 'stack', stack: l['hearth.stack'] };
  if (l['com.docker.compose.project']) return { kind: 'compose', project: l['com.docker.compose.project'] };
  if (l['hearth.network']) return { kind: 'hearth' };
  return { kind: 'other' };
}

/**
 * Netz aus `docker network inspect` für die Oberfläche.
 * containers: Liste aus docker.listContainers (für Namen, Labels, Status).
 */
function toModel(n, containers = []) {
  const byId = new Map(containers.map((c) => [c.Id, c]));
  const origin = originOf(n);
  const subnets = (n.IPAM?.Config || []).filter((c) => c.Subnet).map((c) => ({
    subnet: c.Subnet, gateway: c.Gateway || null, ipRange: c.IPRange || null,
  }));
  const member = (id, name, ipv4) => {
    const c = byId.get(id) || {};
    return {
      id,
      name: name || ((c.Names || [])[0] || '').replace(/^\//, '') || id.slice(0, 12),
      ipv4: ipv4 || null,
      state: c.State || null,
      self: (c.Labels || {})['hearth.self'] === 'true',
    };
  };
  // inspect nennt nur laufende Container. Gestoppte, die im Netz sind,
  // stehen in listContainers (NetworkSettings.Networks) – sonst sähe ein Netz
  // leer aus, ließe sich löschen und der Container startet danach nicht mehr.
  const seen = new Map(Object.entries(n.Containers || {}).map(([id, m]) => [id, member(id, m.Name, (m.IPv4Address || '').split('/')[0])]));
  for (const c of containers) {
    if (seen.has(c.Id)) continue;
    const ep = Object.entries(c.NetworkSettings?.Networks || {}).find(([k, v]) => v?.NetworkID === n.Id || (!v?.NetworkID && k === n.Name));
    if (ep) seen.set(c.Id, member(c.Id, null, ep[1].IPAMConfig?.IPv4Address || ep[1].IPAddress));
  }
  const members = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  const system = origin.kind === 'system';
  return {
    id: n.Id,
    name: n.Name,
    driver: n.Driver,
    scope: n.Scope,
    internal: !!n.Internal,
    ipv6: !!n.EnableIPv6,
    parent: n.Options?.parent || null,
    created: n.Created || null,
    origin,
    subnets,
    containers: members,
    canDelete: !system && members.length === 0,
    // Nur Netze mit eigenem Subnetz erlauben feste Adressen; bridge nie.
    fixedIp: !system && subnets.length > 0 && !!(n.IPAM?.Config || []).length && n.Name !== 'bridge',
    canConnect: !['host', 'null', 'none'].includes(n.Driver) && n.Name !== 'none' && n.Name !== 'host',
  };
}

// ── Prüfungen ──────────────────────────────────────────────────────────────

/**
 * Anlegen: aus der Eingabe die Optionen für docker.createNetwork.
 *   existing: Modelle der vorhandenen Netze, ifaces: hostInterfaces()
 */
function planCreate(body, { existing = [], ifaces = [] } = {}) {
  const b = body || {};
  const name = String(b.name || '').trim();
  if (!NAME_RE.test(name)) throw httpError(400, 'Name: Buchstaben, Ziffern, Punkt, Binde- und Unterstrich, höchstens 63 Zeichen.');
  if (existing.some((n) => n.name === name)) throw httpError(409, `Ein Netz „${name}“ gibt es schon.`);
  const driver = b.driver === 'macvlan' ? 'macvlan' : 'bridge';

  let subnet = null, gateway = null, ipRange = null, parent = null;
  if (b.subnet) {
    subnet = parseCidr(b.subnet);
    if (!subnet) throw httpError(400, 'Subnetz bitte als CIDR angeben, z. B. 10.20.0.0/24.');
    if (subnet.bits > 29) throw httpError(400, 'Das Subnetz ist zu klein (höchstens /29).');
  }
  if (driver === 'macvlan') {
    parent = String(b.parent || '');
    const iface = ifaces.find((i) => i.name === parent);
    if (!iface) throw httpError(400, 'Bitte eine Netzwerkkarte des Servers wählen.');
    // Ohne Angabe: das Netz der Karte.
    if (!subnet) subnet = parseCidr(iface.cidr);
    if (!inCidr(iface.address, subnet)) throw httpError(400, `Das Subnetz muss zum Netz der Karte ${parent} passen (${iface.cidr}).`);
    if (!b.gateway) throw httpError(400, 'Für ein Macvlan-Netz brauchst du das Gateway (meist dein Router).');
  }
  if (b.gateway) {
    if (!subnet) throw httpError(400, 'Ein Gateway geht nur mit Subnetz.');
    if (!inCidr(b.gateway, subnet)) throw httpError(400, 'Das Gateway liegt nicht im Subnetz.');
    gateway = String(b.gateway).trim();
  }
  if (b.ipRange) {
    ipRange = parseCidr(b.ipRange);
    if (!ipRange || !subnet || ipRange.first < subnet.first || ipRange.last > subnet.last) {
      throw httpError(400, 'Der Adressbereich muss als CIDR im Subnetz liegen, z. B. 192.168.1.200/29.');
    }
    if (gateway && inCidr(gateway, ipRange)) throw httpError(400, 'Das Gateway darf nicht im Adressbereich der Container liegen.');
  }
  if (subnet) {
    for (const n of existing) {
      if (driver === 'macvlan' && n.driver === 'macvlan' && n.parent === parent) {
        throw httpError(409, `Auf ${parent} gibt es schon das Macvlan-Netz „${n.name}“.`);
      }
      for (const s of n.subnets || []) {
        if (n.driver === 'macvlan' && driver === 'macvlan') continue;
        if (overlaps(subnet, s.subnet)) throw httpError(409, `Das Subnetz überschneidet sich mit „${n.name}“ (${s.subnet}).`);
      }
    }
    if (driver === 'bridge') {
      const hit = ifaces.find((i) => overlaps(subnet, i.cidr));
      if (hit) throw httpError(409, `Das Subnetz überschneidet sich mit dem Netz von ${hit.name} (${hit.cidr}). Der Server käme dann nicht mehr an diese Adressen.`);
    }
  }

  const ipam = subnet ? [{ Subnet: cidrString(subnet), ...(gateway ? { Gateway: gateway } : {}), ...(ipRange ? { IPRange: cidrString(ipRange) } : {}) }] : [];
  return {
    Name: name,
    Driver: driver,
    CheckDuplicate: true,
    Attachable: true,
    Internal: driver === 'bridge' && !!b.internal,
    IPAM: { Driver: 'default', Config: ipam },
    Options: driver === 'macvlan' ? { parent } : {},
    Labels: { 'hearth.network': 'true' },
  };
}

/** Löschen erlaubt? Wirft sonst. */
function assertDeletable(net) {
  if (!net) throw httpError(404, 'Netz nicht gefunden.');
  if (net.origin.kind === 'system') throw httpError(403, `„${net.name}“ gehört zu Docker und lässt sich nicht löschen.`);
  if (net.containers.length) throw httpError(409, `„${net.name}“ wird noch von ${net.containers.length} Container(n) benutzt.`);
}

/**
 * Verbinden: Endpoint-Optionen. ip nur bei Netzen mit eigenem Subnetz, im
 * Subnetz, nicht das Gateway und nicht schon vergeben.
 */
function planConnect(net, container, body) {
  if (!net) throw httpError(404, 'Netz nicht gefunden.');
  if (!net.canConnect) throw httpError(400, `Mit „${net.name}“ kann man nicht nachträglich verbinden.`);
  if (!container) throw httpError(404, 'Container nicht gefunden.');
  const mode = container.HostConfig?.NetworkMode || '';
  if (mode === 'host' || mode === 'none' || mode.startsWith('container:')) {
    throw httpError(409, `„${container.name}“ nutzt das Netz ${mode}; weitere Netze gehen dann nicht.`);
  }
  if (net.containers.some((m) => m.id === container.Id)) throw httpError(409, `„${container.name}“ ist schon in „${net.name}“.`);
  const b = body || {};
  const ep = {};
  if (b.alias) {
    const a = String(b.alias).trim();
    if (!ALIAS_RE.test(a)) throw httpError(400, 'Alias: Buchstaben, Ziffern, Punkt, Binde- und Unterstrich.');
    ep.Aliases = [a];
  }
  if (b.ip) {
    const ip = String(b.ip).trim();
    if (!net.fixedIp) throw httpError(400, `„${net.name}“ hat kein eigenes Subnetz; feste Adressen gehen nur dort.`);
    const s = net.subnets.find((x) => inCidr(ip, x.subnet));
    if (!s) throw httpError(400, `${ip} liegt nicht im Subnetz von „${net.name}“.`);
    const c = parseCidr(s.subnet);
    const n = ipToInt(ip);
    if (n === c.first || n === c.last) throw httpError(400, `${ip} ist Netz- oder Broadcast-Adresse.`);
    if (s.gateway && ip === s.gateway) throw httpError(400, `${ip} ist das Gateway.`);
    const used = net.containers.find((m) => m.ipv4 === ip);
    if (used) throw httpError(409, `${ip} hat schon „${used.name}“.`);
    ep.IPAMConfig = { IPv4Address: ip };
  }
  return ep;
}

/** Trennen erlaubt? Hearth selbst nie. */
function assertDisconnectable(net, containerId) {
  if (!net) throw httpError(404, 'Netz nicht gefunden.');
  const m = net.containers.find((x) => x.id === containerId || x.name === containerId);
  if (!m) throw httpError(404, 'Der Container ist nicht in diesem Netz.');
  if (m.self) throw httpError(403, 'Hearths eigene Container trennt Hearth nicht.');
  return m;
}

/**
 * Beim Neu-Erstellen kann Docker nur ein Netz mitgeben. Welche weiteren
 * Netze danach wieder anzuhängen sind, mit Alias und fester IP:
 * alle bisherigen außer dem alten und dem neuen Haupt-Netz. Bei host/none
 * oder container: geht keins. Docker trägt die kurze ID selbst als Alias
 * ein; die alte fällt weg.
 */
function extraEndpoints(networks, { oldPrimary, newPrimary, oldId = '' } = {}) {
  const np = String(newPrimary || 'bridge');
  if (np === 'host' || np === 'none' || np.startsWith('container:')) return [];
  const shortId = String(oldId).slice(0, 12);
  const op = oldPrimary === 'default' ? 'bridge' : oldPrimary;
  return Object.entries(networks || {})
    .filter(([name]) => name !== op && name !== np && name !== 'host' && name !== 'none')
    .map(([name, ep]) => {
      const cfg = {};
      const aliases = (ep?.Aliases || []).filter((a) => a && a !== shortId && a !== String(oldId));
      if (aliases.length) cfg.Aliases = aliases;
      if (ep?.IPAMConfig?.IPv4Address) cfg.IPAMConfig = { IPv4Address: ep.IPAMConfig.IPv4Address };
      return { name, EndpointConfig: cfg };
    });
}

/**
 * Netzwerk-Modus beim Anlegen und Bearbeiten eines Containers:
 * bridge, host, none, container:<name> oder der Name eines Netzes.
 * Ob das Netz existiert, sagt Docker beim Anlegen.
 */
function networkMode(v) {
  const s = String(v ?? '').trim();
  if (!s) return 'bridge';
  if (NAME_RE.test(s)) return s;
  if (/^container:[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(s)) return s;
  throw httpError(400, `Ungültiger Netzwerk-Modus „${s.slice(0, 80)}“.`);
}

/** Container, die sich mit weiteren Netzen verbinden lassen (aus listContainers). */
function candidates(containers) {
  return (containers || []).filter((c) => {
    const mode = c.HostConfig?.NetworkMode || '';
    if ((c.Labels || {})['hearth.self'] === 'true') return false;
    return mode !== 'host' && mode !== 'none' && !mode.startsWith('container:');
  }).map((c) => ({ id: c.Id, name: ((c.Names || [])[0] || '').replace(/^\//, ''), state: c.State }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Ungenutzte Netze, die „Aufräumen“ löscht: eigene und fremde. Netze von
 * Stacks und Compose-Projekten bleiben (die legen sie beim nächsten Start
 * ohnehin wieder an); einzeln löschen geht trotzdem.
 */
function unused(models) {
  return models.filter((n) => n.canDelete && (n.origin.kind === 'hearth' || n.origin.kind === 'other'));
}

module.exports = {
  SYSTEM_NAMES, ipToInt, intToIp, parseCidr, inCidr, overlaps, maskBits,
  hostInterfaces, originOf, toModel, planCreate, assertDeletable, planConnect,
  assertDisconnectable, unused, candidates, extraEndpoints, networkMode,
};
