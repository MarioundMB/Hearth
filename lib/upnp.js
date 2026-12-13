'use strict';

// Asks the router for its WAN IPv4 address over UPnP IGD (SSDP discovery,
// then the SOAP action GetExternalIPAddress). Read-only: Hearth never opens
// ports this way. Many routers answer this by default (FRITZ!Box: "Status-
// informationen über UPnP übertragen"); if none answers, the result is null
// and the DS-Lite check says "unknown".

const dgram = require('dgram');
const { isPrivate4 } = require('./net-checks');

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;
const SEARCH_TARGET = 'urn:schemas-upnp-org:device:InternetGatewayDevice:1';
const SERVICES = ['urn:schemas-upnp-org:service:WANIPConnection:1', 'urn:schemas-upnp-org:service:WANIPConnection:2',
  'urn:schemas-upnp-org:service:WANPPPConnection:1'];

function searchMessage() {
  return [
    'M-SEARCH * HTTP/1.1',
    `HOST: ${SSDP_ADDR}:${SSDP_PORT}`,
    'MAN: "ssdp:discover"',
    'MX: 2',
    `ST: ${SEARCH_TARGET}`,
    '', '',
  ].join('\r\n');
}

// LOCATION header of an SSDP answer.
function parseLocation(msg) {
  const m = String(msg || '').match(/^location:\s*(\S+)\s*$/im);
  if (!m) return null;
  try {
    const u = new URL(m[1]);
    // Only a router in the LAN: the answer could come from any device, and
    // Hearth should not be talked into fetching some other address.
    return u.protocol === 'http:' && isPrivate4(u.hostname) ? u.href : null;
  } catch (_) { return null; }
}

// From the device description: the first WAN*Connection service with its
// absolute control URL.
function parseControl(xml, location) {
  const s = String(xml || '');
  for (const blk of s.split(/<service>/i).slice(1)) {
    const type = (blk.match(/<serviceType>\s*([^<]+?)\s*<\/serviceType>/i) || [])[1];
    const ctl = (blk.match(/<controlURL>\s*([^<]+?)\s*<\/controlURL>/i) || [])[1];
    if (type && ctl && SERVICES.includes(type)) {
      try {
        const u = new URL(ctl, location);
        if (u.protocol === 'http:' && u.hostname === new URL(location).hostname) return { service: type, url: u.href };
      } catch (_) { /* skip */ }
    }
  }
  return null;
}

function soapBody(service) {
  return '<?xml version="1.0"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:GetExternalIPAddress xmlns:u="${service}"/></s:Body></s:Envelope>`;
}

function parseExternalIp(xml) {
  const m = String(xml || '').match(/<NewExternalIPAddress>\s*([^<]*?)\s*<\/NewExternalIPAddress>/i);
  return m ? m[1] : null;
}

function discover({ timeoutMs = 2500, socketFactory = () => dgram.createSocket({ type: 'udp4', reuseAddr: true }) } = {}) {
  return new Promise((resolve) => {
    let sock;
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.close(); } catch (_) { /* closed */ }
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      sock = socketFactory();
      sock.on('error', () => finish(null));
      sock.on('message', (msg) => { const loc = parseLocation(msg.toString()); if (loc) finish(loc); });
      const m = Buffer.from(searchMessage());
      sock.send(m, 0, m.length, SSDP_PORT, SSDP_ADDR, (err) => { if (err) finish(null); });
    } catch (_) { finish(null); }
  });
}

// Router's WAN IPv4, or null when no router answers within the time.
async function routerWanIp({ fetchImpl = fetch, timeoutMs = 2500, discoverImpl = discover } = {}) {
  const location = await discoverImpl({ timeoutMs });
  if (!location) return null;
  try {
    const desc = await fetchImpl(location, { signal: AbortSignal.timeout(timeoutMs) });
    const ctl = parseControl(await desc.text(), location);
    if (!ctl) return null;
    const r = await fetchImpl(ctl.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${ctl.service}#GetExternalIPAddress"` },
      body: soapBody(ctl.service),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return parseExternalIp(await r.text()) || null;
  } catch (_) { return null; }
}

module.exports = { searchMessage, parseLocation, parseControl, soapBody, parseExternalIp, discover, routerWanIp };
