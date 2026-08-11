'use strict';

const os = require('os');

// Interfaces that are usually virtual and almost never the Wi-Fi you meant.
const VIRTUAL = /^(docker|br-|veth|virbr|vboxnet|vmnet|utun|tun|tap|ppp|zt|wg|lo)/i;

/** Rank private ranges by how likely they are to be the local Wi-Fi network. */
function privateRank(ip) {
  if (ip.startsWith('192.168.')) return 0;
  const [a, b] = ip.split('.').map(Number);
  if (a === 10) return 1;
  if (a === 172 && b >= 16 && b <= 31) return 2;
  if (a === 169 && b === 254) return 5; // Link-local: last resort.
  return 4;
}

/**
 * Every usable IPv4 address on this machine, best candidate first.
 * @returns {Array<{ address: string, name: string }>}
 */
function localAddresses() {
  const found = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const addr of addrs || []) {
      // Node <18 reports family as a string, newer versions as a number.
      const isIPv4 = addr.family === 'IPv4' || addr.family === 4;
      if (!isIPv4 || addr.internal) continue;
      found.push({ address: addr.address, name });
    }
  }

  return found.sort((a, b) => {
    const virtual = (VIRTUAL.test(a.name) ? 1 : 0) - (VIRTUAL.test(b.name) ? 1 : 0);
    if (virtual !== 0) return virtual;
    const rank = privateRank(a.address) - privateRank(b.address);
    if (rank !== 0) return rank;
    return a.name.localeCompare(b.name);
  });
}

/** The address to advertise in the QR code. */
function bestAddress() {
  const [first] = localAddresses();
  return first ? first.address : '127.0.0.1';
}

module.exports = { localAddresses, bestAddress };
