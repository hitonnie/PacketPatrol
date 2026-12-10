import type { NetEngine, PacketLeg } from './engine';
import type { Device, Iface, StaticRoute6 } from './model';

export function ipv6Address(value: string): string | null {
  if (!/^[0-9a-f:]+$/i.test(value) || !value.includes(':')) return null;
  try {
    return new URL('http://[' + value + ']').hostname.slice(1, -1);
  } catch {
    return null;
  }
}

function numberOf(address: string): bigint {
  const [left, right] = address.split('::');
  const head = left ? left.split(':') : [];
  const tail = right ? right.split(':') : [];
  const parts = right === undefined ? head : [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail];
  return parts.reduce((n, part) => (n << 16n) | BigInt('0x' + part), 0n);
}

export function ipv6Matches(address: string, network: string, prefix: number): boolean {
  const shift = BigInt(128 - prefix);
  return numberOf(address) >> shift === numberOf(network) >> shift;
}

export function parseIpv6Prefix(value: string): { address: string; prefix: number } | null {
  const [raw, size, ...extra] = value.split('/');
  const address = ipv6Address(raw);
  if (!address || extra.length || !/^\d{1,3}$/.test(size ?? '') || Number(size) > 128) return null;
  return { address, prefix: Number(size) };
}

interface Route6 extends StaticRoute6 {
  iface: Iface;
}

export function ipv6Routes(engine: NetEngine, device: Device): Route6[] {
  const connected = device.ifaces.flatMap((iface) => iface.ipv6 && engine.oper(iface).up
    ? [{ ...iface.ipv6, nextHop: null, iface }]
    : []);
  return [...connected, ...(device.ios?.ipv6Routes ?? []).flatMap((route) => {
    const nextHop = route.nextHop;
    const onLink = nextHop && connected.find((entry) => ipv6Matches(nextHop, entry.address, entry.prefix));
    return onLink ? [{ ...route, iface: onLink.iface }] : [];
  })].sort((a, b) => b.prefix - a.prefix || Number(!!a.nextHop) - Number(!!b.nextHop));
}

export function traceIpv6(engine: NetEngine, source: string, target: string): { ok: boolean; hops: string[]; detail: string } {
  const address = ipv6Address(target);
  const endpoints = Object.values(engine.net.devices).flatMap((device) => device.ifaces.flatMap((iface) =>
    iface.ipv6 && engine.oper(iface).up ? [{ device, iface, address: iface.ipv6.address }] : []));
  const fail = (hops: string[], detail: string) => ({ ok: false, hops, detail });
  const walk = (origin: string, destination: string) => {
    let device = engine.dev(origin);
    const visited = new Set<string>();
    const leg: PacketLeg = { source: origin, links: [], viaWireless: null, end: origin, failed: false };
    const hops: string[] = [];
    while (device && !visited.has(device.id)) {
      visited.add(device.id);
      hops.push(device.name);
      leg.end = device.id;
      if (endpoints.some((entry) => entry.device === device && entry.address === destination)) return { ok: true, hops, detail: 'Reply received', leg };
      const routes = ipv6Routes(engine, device);
      const route = routes.find((entry) => ipv6Matches(destination, entry.address, entry.prefix));
      const nextHop = route ? route.nextHop ?? destination : device.host?.ipv6Gateway;
      const iface = route?.iface ?? (nextHop ? routes.find((entry) => !entry.nextHop && ipv6Matches(nextHop, entry.address, entry.prefix))?.iface : undefined);
      if (!nextHop || !iface) return { ...fail(hops, device.name + ': no IPv6 route'), leg };
      const segment = engine.segOfIface(iface.id);
      const neighbor = segment === undefined ? undefined : endpoints.find((entry) => entry.address === nextHop && engine.segOfIface(entry.iface.id) === segment);
      if (!neighbor) return { ...fail(hops, device.name + ': no IPv6 neighbor response from ' + nextHop), leg };
      if (engine.onPacket) leg.links.push(...engine.l2Path('if:' + iface.id, 'if:' + neighbor.iface.id));
      device = neighbor.device;
    }
    return { ...fail(hops, 'IPv6 routing loop'), leg };
  };
  const src = endpoints.find((entry) => entry.device.id === source);
  const dst = endpoints.find((entry) => entry.address === address);
  if (!address || !src) return fail([], 'Check the IPv6 destination and source address.');
  const forward = walk(source, address);
  const reply = forward.ok && dst ? walk(dst.device.id, src.address) : null;
  engine.onPacket?.({
    request: { ...forward.leg, failed: !forward.ok },
    reply: reply ? { ...reply.leg, failed: !reply.ok } : undefined,
  });
  return !reply || reply.ok ? forward : fail(forward.hops, 'Reply path: ' + reply.detail);
}
