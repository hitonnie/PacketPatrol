import { pick } from '../core/rng';
import { BRANCH, installBranch } from '../net/branch';
import { amendStartup, snapshotConfig } from '../net/config';
import { providerLossAt } from '../net/internet';
import { traceIpv6 } from '../net/ipv6';
import { emptyIos, makeDevice, makeIface, shortIf } from '../net/model';
import { connect, nextMac } from '../net/topology';
import type { Incident } from '../sim/types';
import { ISP_PROBES, pathProbe } from './response';
import type { ScenarioDef, ScenarioHost, SolutionStep } from './types';

const CORE = 'core-sw1';
const DHCP_NODE = 'dhcp-edge';
const DHCP_SERVER = '10.10.100.60';
const EDGE_NEXT_HOP = '10.0.0.1';
const DHCP_VLAN = 'Vlan10';
const BPDU_SWITCH = 'desk-managed-switch';
const BACKUP_IFACE = 'GigabitEthernet0/0/2';
const REMOTE_PC = '172.20.200.10';
const REMOTE_NET = '172.20.200.0';
const MASK24 = '255.255.255.0';
const BACKUP_PEER = '10.255.2.2';
const WRONG_BACKUP_PEER = '10.255.2.3';
const MGMT_PREFIX = '10.10.99.8';
const MGMT_MASK = '255.255.255.248';
const MONITOR = 'srv-backup';
const SWITCHES = ['10.10.99.11', '10.10.99.12', '10.10.99.13'];
const IPV6_PEER = '2001:db8:ff::2';
const IPV6_WRONG_PEER = '2001:db8:ff::9';
const IPV6_PREFIX = '2001:db8:200::';
const IPV6_REMOTE = '2001:db8:200::10';

const cli = (dev: string, ...commands: string[]): SolutionStep => ({ cli: dev, cmds: ['enable', 'configure terminal', ...commands, 'end'] });
const ping = (h: ScenarioHost, source: string, destination: string) => h.e.roundTrip(source, destination, 'icmp', 0, false);
const relayed = (h: ScenarioHost) => h.e.iface(CORE, DHCP_VLAN)?.helper.includes(DHCP_SERVER) ?? false;
const deviceId = (inc: Incident) => String(inc.data.dev);
const portName = (inc: Incident) => String(inc.data.port);
const switchId = (inc: Incident) => String(inc.data.sw);

function dhcpServer(h: ScenarioHost) {
  const existing = h.dev(DHCP_NODE);
  if (existing) return existing;
  const core = h.dev(CORE);
  const port = core.ifaces.find((iface) => iface.description === '' && iface.shutdown &&
    iface.name.startsWith('GigabitEthernet1/0/') && !h.e.peerOf(core.id, iface.name));
  if (!port) return null;
  const net = h.e.net;
  const server = makeDevice(DHCP_NODE, 'DHCP-EDGE', 'firewall', 'Central IOS DHCP router', 'server', {
    x: core.pos.x + 48, y: core.pos.y + 24,
  });
  const lan = 'GigabitEthernet0/0/0';
  server.ios = { ...emptyIos(), ipRouting: true, routes: [
    { net: '0.0.0.0', mask: '0.0.0.0', nextHop: '10.10.100.1', iface: null, ad: 1 },
  ] };
  server.ifaces.push(makeIface(server.id, lan, nextMac(net, 'cisco'), { ip: DHCP_SERVER, mask: MASK24 }));
  net.devices[server.id] = server;
  Object.assign(port, { shutdown: false, accessVlan: 100, description: 'DHCP-EDGE' });
  connect(net, [core.id, port.name], [server.id, lan], 'copper', 'server');
  amendStartup(core, (config) => {
    const saved = config.ifaces.find((iface) => iface.name === port.name);
    if (saved) Object.assign(saved, { shutdown: false, accessVlan: 100, description: 'DHCP-EDGE' });
  });
  h.invalidate();
  return server;
}

function branchReady(h: ScenarioHost): boolean {
  if (h.s.incidents.some((inc) => inc.status !== 'resolved' && inc.affectedDevs.some((id) => id.startsWith('branch-')))) return false;
  if (installBranch(h.e.net)) h.invalidate();
  return [BRANCH.admin, BRANCH.support].every((id) => ping(h, id, REMOTE_PC).ok);
}

function addBackupPath(h: ScenarioHost) {
  const net = h.e.net;
  const r1 = h.dev(BRANCH.router);
  const r2 = h.dev(BRANCH.remote);
  if (!r1.ifaces.some((iface) => iface.name === BACKUP_IFACE)) {
    for (const [router, ip] of [[r1, '10.255.2.1'], [r2, BACKUP_PEER]] as const) {
      router.ifaces.push(makeIface(router.id, BACKUP_IFACE, nextMac(net, 'cisco'), {
        ip, mask: '255.255.255.248', description: 'Standby WAN to the other branch router',
      }));
    }
    connect(net, [r1.id, BACKUP_IFACE], [r2.id, BACKUP_IFACE], 'fiber', 'uplink');
    for (const prefix of ['172.20.110.0', '172.20.120.0']) {
      const route = { net: prefix, mask: MASK24, nextHop: '10.255.2.1', iface: null, ad: 200 };
      r2.ios!.routes.push(route);
      amendStartup(r2, (config) => config.ios.routes.push(route));
    }
    h.invalidate();
  }
  return Object.values(net.links).find((link) => link.a.dev === r1.id && link.a.iface === BACKUP_IFACE)!;
}

function branchIpv6(h: ScenarioHost): void {
  for (const [id, iface, address] of [
    [BRANCH.router, BRANCH.transit, '2001:db8:ff::1'],
    [BRANCH.remote, BRANCH.transit, IPV6_PEER],
    [BRANCH.router, BRANCH.lan + '.110', '2001:db8:110::1'],
    [BRANCH.remote, BRANCH.lan, '2001:db8:200::1'],
    [BRANCH.admin, 'Ethernet', '2001:db8:110::10'],
    [BRANCH.remotePc, 'Ethernet', IPV6_REMOTE],
  ] as const) {
    const port = h.e.iface(id, iface)!;
    port.ipv6 ??= { address, prefix: 64 };
  }
  h.dev(BRANCH.admin).host!.ipv6Gateway ??= '2001:db8:110::1';
  h.dev(BRANCH.remotePc).host!.ipv6Gateway ??= '2001:db8:200::1';
  h.dev(BRANCH.router).ios!.ipv6Routes ??= [{ address: IPV6_PREFIX, prefix: 64, nextHop: IPV6_PEER }];
  h.dev(BRANCH.remote).ios!.ipv6Routes ??= [{ address: '2001:db8:110::', prefix: 64, nextHop: '2001:db8:ff::1' }];
}

export const OPERATIONS_SCENARIOS: ScenarioDef[] = [
  {
    id: 'dhcp-relay-missing', name: 'DHCP: Missing relay on the Engineering gateway', category: 'DHCP',
    severity: 2, minDay: 2, weight: 0.75, detect: 'users', workHoursOnly: true,
    response: {
      impact: 'group', team: 'network',
      probes: [
        { label: 'Check Engineering DHCP leases', run(h, inc) {
          const status = inc.affectedDevs.map((id) => `${h.dev(id).name}: ${h.dev(id).host?.ip ?? 'no lease'}`);
          return { ok: inc.affectedDevs.every((id) => h.hostOnline(id)), detail: status.join(', ') };
        } },
        pathProbe('Check the DHCP server from CORE-SW1', CORE, DHCP_SERVER),
        { label: 'Read Vlan10 relay settings', run: (h) => ({ ok: relayed(h), detail: `Vlan10 helper addresses: ${h.e.iface(CORE, DHCP_VLAN)?.helper.join(', ') || 'none'}` }) },
      ],
    },
    inject(h) {
      const clients = h.hostsInVlan(10).filter((d) => d.kind === 'pc' && d.host?.dhcp);
      const core = h.dev(CORE).ios!;
      const svi = h.e.iface(CORE, DHCP_VLAN);
      const pool = core.dhcpPools.find((entry) => entry.network === '10.10.10.0');
      if (clients.length < 2 || clients.some((d) => !h.hostOnline(d.id)) || !svi ||
          (!pool && !relayed(h))) return null;
      const device = dhcpServer(h);
      if (!device?.ios || !ping(h, CORE, DHCP_SERVER).ok) return null;
      const server = device.ios;
      if (pool) {
        if (server.dhcpPools.some((entry) => entry.network === pool.network)) return null;
        core.dhcpPools = core.dhcpPools.filter((entry) => entry !== pool);
        server.dhcpPools.push(pool);
        const reserved = core.dhcpExcluded.filter((entry) => entry.start.startsWith('10.10.10.'));
        server.dhcpExcluded.push(...reserved);
        server.dhcpBindings.push(...core.dhcpBindings.filter((entry) => entry.pool === pool.name));
        core.dhcpBindings = core.dhcpBindings.filter((entry) => entry.pool !== pool.name);
        amendStartup(h.dev(CORE), (config) => {
          config.ios.dhcpPools = config.ios.dhcpPools.filter((entry) => entry.name !== pool.name);
          const saved = config.ifaces.find((iface) => iface.name === DHCP_VLAN);
          if (saved && !saved.helper.includes(DHCP_SERVER)) saved.helper.push(DHCP_SERVER);
        });
        device.ios.startup = snapshotConfig(device);
      }
      svi.helper = svi.helper.filter((address) => address !== DHCP_SERVER);
      const affected = clients.map((d) => d.id);
      h.invalidate();
      h.forceRenew(affected);
      return { data: {}, affected };
    },
    alert: () => ({ title: 'New leases fail on one floor', symptom: 'Engineering workstations show 169.254 addresses after a DHCP change. Design workstations still lease addresses normally.', area: 'Engineering VLAN 10' }),
    resolved: (h, inc) => relayed(h) && inc.affectedDevs.every((id) => h.hostOnline(id)),
    whyNot: () => 'Restore the relay on CORE-SW1 Vlan10 and renew the affected DHCP leases.',
    hints: () => [
      'Read ipconfig /all on an Engineering PC and compare with another team.',
      'Use show ip interface vlan 10 on CORE-SW1. Check the helper address and confirm the server is reachable at 10.10.100.60.',
      'On Vlan10 add ip helper-address 10.10.100.60. Renew by running ipconfig /renew or let the clients retry.',
    ],
    manual: ['dhcp-relay', 'dhcp'],
    rootCause: () => 'After the Engineering pool moved to a central server, VLAN 10 no longer relayed its DHCP requests.',
    fix: () => 'Restore the DHCP relay and verify leases and gateway reachability.',
    solution: (inc) => [cli(CORE, 'interface Vlan10', `ip helper-address ${DHCP_SERVER}`), { renew: inc.affectedDevs }],
  },
  {
    id: 'bpdu-guard-trip', name: 'Spanning tree: BPDU Guard trips at a desk', category: 'Switching',
    severity: 3, minDay: 1, weight: 0.9, detect: 'users', workHoursOnly: true,
    response: {
      impact: 'endpoint', team: 'field',
      probes: [
        { label: 'Check the desk link', run(h, inc) {
          const state = h.e.oper(h.e.iface(switchId(inc), portName(inc))!);
          return { ok: state.up, detail: `${h.dev(switchId(inc)).name} ${shortIf(portName(inc))}: ${state.up ? 'up' : state.reason}` };
        } },
        { label: 'Collect switch log evidence', run(h, inc) {
          const port = shortIf(portName(inc));
          const log = h.dev(switchId(inc)).logs.slice().reverse().find((line) => line.msg.includes(port) && /bpduguard/i.test(line.msg) && line.t >= inc.createdAt);
          return { ok: !log, detail: log?.msg ?? 'No new BPDU Guard event on this interface.' };
        } },
      ],
    },
    inject(h, opts) {
      if (h.dev(BPDU_SWITCH)) return null;
      const choices = Object.values(h.e.net.devices).flatMap((dev) => {
        if (dev.kind !== 'pc' || !dev.ownerId || (opts?.target && dev.ownerId !== opts.target) || !h.hostOnline(dev.id) ||
            h.s.incidents.some((inc) => inc.status !== 'resolved' && inc.affectedDevs.includes(dev.id))) return [];
        const access = h.accessPort(dev.id);
        return access?.port.bpduguard && h.e.oper(access.port).up ? [{ dev, access }] : [];
      });
      if (!choices.length) return null;
      const { dev, access } = pick(h.rng, choices);
      const rogue = h.addRogue({ id: BPDU_SWITCH, name: 'DESK-MANAGED-SW', model: 'Managed desk switch', vendor: 'netgear',
        swId: access.sw.id, port: access.port.name, ip: null, mask: null, sendsBpdu: true, pos: { ...dev.pos, x: dev.pos.x + 12 } });
      rogue.rogue!.restoreLink = { a: [access.sw.id, access.port.name], b: [dev.id, dev.ifaces[0].name] };
      access.port.errDisabled = 'bpduguard';
      h.e.log(access.sw.id, `%PM-4-ERR_DISABLE: bpduguard error detected on ${shortIf(access.port.name)}, putting port in err-disable state`);
      return { data: { dev: dev.id, sw: access.sw.id, port: access.port.name }, affected: [dev.id] };
    },
    alert: (h, inc) => ({ title: 'A desk lost link after equipment was moved', symptom: `${h.dev(deviceId(inc)).name} reports no Ethernet link. Nearby desks still work.`, area: 'Single desk connection' }),
    resolved(h, inc) {
      const port = h.e.iface(switchId(inc), portName(inc));
      return !h.dev(BPDU_SWITCH) && !!port?.bpduguard && !port.errDisabled && h.hostOnline(deviceId(inc));
    },
    whyNot: () => 'Remove the managed desk switch, recover the port, keep BPDU Guard enabled, and confirm the PC has a lease.',
    hints: (inc, h) => [
      'Find the access port through the switch log or the ticket’s desk-link test.',
      `Use show logging on ${h.dev(switchId(inc)).name}. Open DESK-MANAGED-SW in Network > Devices and remove the extra switch.`,
      `On ${h.dev(switchId(inc)).name}, run clear errdisable interface ${shortIf(portName(inc))} in privileged mode. Renew the PC lease if needed.`,
    ],
    manual: ['bpdu-recovery', 'stp'],
    rootCause: () => 'A managed switch sent spanning-tree BPDUs into a protected edge port.',
    fix: () => 'Remove the extra switch and recover the desk port with BPDU Guard intact.',
    solution: (inc) => [
      { act: 'remove-device', dev: BPDU_SWITCH },
      { cli: switchId(inc), cmds: ['enable', `clear errdisable interface ${shortIf(portName(inc))}`] },
      { renew: [deviceId(inc)] },
    ],
  },
  {
    id: 'monitoring-route-blackhole', name: 'Monitoring: Collector loses access to switch management', category: 'Routing',
    severity: 3, minDay: 2, weight: 0.8, detect: 'monitoring', workHoursOnly: true,
    response: { impact: 'monitoring', team: 'network', probes: [
      pathProbe('Poll SW-ENG from the collector', MONITOR, SWITCHES[0]),
      pathProbe('Poll SW-DQA from the collector', MONITOR, SWITCHES[1]),
      pathProbe('Check SW-ENG from the NOC workstation', 'noc-pc', SWITCHES[0]),
    ] },
    inject(h) {
      const routes = h.dev(CORE).ios!.routes;
      if (routes.some((route) => route.net === MGMT_PREFIX && route.mask === MGMT_MASK) ||
          SWITCHES.some((ip) => !ping(h, MONITOR, ip).ok)) return null;
      routes.push({ net: MGMT_PREFIX, mask: MGMT_MASK, nextHop: EDGE_NEXT_HOP, iface: null, ad: 1 });
      h.e.log(CORE, '%SYS-5-CONFIG_I: Management route template imported');
      return { data: {}, affected: ['sw-eng', 'sw-dqa', 'sw-office'] };
    },
    alert: () => ({ title: 'Three switches stopped answering the monitoring collector', symptom: 'The collector on SRV-BACKUP lost reachability to the switch management addresses. Staff still report normal access to applications.', area: 'Switch management network' }),
    resolved: (h) => SWITCHES.every((ip) => ping(h, MONITOR, ip).ok && ping(h, 'noc-pc', ip).ok),
    whyNot: () => 'The collector must reach all three management addresses.',
    hints: () => [
      'Compare the collector on SRV-BACKUP with NOC-PC, which is already on the management VLAN.',
      'Traceroute to 10.10.99.11 from SRV-BACKUP, then inspect show ip route on CORE-SW1.',
      'Remove only the stray 10.10.99.8/29 static route pointing to 10.0.0.1. Let the connected management route take over.',
    ],
    manual: ['monitoring-polling', 'routing'],
    rootCause: () => 'A more-specific static route overrode the connected management network for remote polling.',
    fix: () => 'Remove the stray route and confirm the collector and local management workstation both reach the switches.',
    solution: () => [cli(CORE, `no ip route ${MGMT_PREFIX} ${MGMT_MASK} ${EDGE_NEXT_HOP}`)],
  },
  {
    id: 'wan-failover-next-hop', name: 'WAN: Standby circuit points to the wrong next hop', category: 'Routing',
    severity: 2, minDay: 3, weight: 0.65, detect: 'monitoring', workHoursOnly: true,
    response: { impact: 'branch', team: 'network', probes: [
      pathProbe('Trace from Branch Admin to the remote office', BRANCH.admin, REMOTE_PC),
      pathProbe('Ping the standby WAN peer', BRANCH.router, BACKUP_PEER),
      pathProbe('Ping the primary WAN peer', BRANCH.router, '10.255.1.2'),
    ] },
    inject(h) {
      if (!branchReady(h)) return null;
      const standby = addBackupPath(h);
      const primary = Object.values(h.e.net.links).find((link) => link.a.dev === BRANCH.router && link.a.iface === BRANCH.transit)!;
      const r1 = h.dev(BRANCH.router);
      r1.ios!.routes = r1.ios!.routes.filter((route) => !(route.net === REMOTE_NET && route.mask === MASK24 && route.ad === 200));
      r1.ios!.routes.push({ net: REMOTE_NET, mask: MASK24, nextHop: WRONG_BACKUP_PEER, iface: null, ad: 200 });
      primary.status = 'damaged';
      h.e.log(BRANCH.router, '%LINK-3-UPDOWN: Primary WAN circuit down; standby Ethernet link up');
      return { data: { primary: primary.id, standby: standby.id }, affected: [BRANCH.admin, BRANCH.support, BRANCH.remotePc] };
    },
    alert: () => ({ title: 'Branch unreachable after the primary WAN circuit failed', symptom: 'The provider reports the primary circuit down. The standby link is up, but Branch Admin and Support still lose the remote service.', area: 'Branch WAN' }),
    resolved: (h, inc) => [BRANCH.admin, BRANCH.support].every((id) => {
      const result = ping(h, id, REMOTE_PC);
      return result.ok && result.fwd.links.includes(String(inc.data.standby)) && !!result.rev?.links.includes(String(inc.data.standby));
    }),
    whyNot: () => 'Both branch VLANs must reach the remote workstation over the standby link in both directions.',
    hints: () => [
      'Open BR-R1 through Network > Devices. Test the backup peer separately from the remote workstation.',
      'Compare show running-config with show ip route. The backup peer is 10.255.2.2.',
      'Remove the standby route using 10.255.2.3. Add the route through 10.255.2.2 with distance 200, then verify traffic crosses the standby link.',
    ],
    manual: ['wan-failover', 'routing'],
    rootCause: () => 'The floating static route used the wrong standby neighbor, so the router lost a usable path after the primary failed.',
    fix: () => 'Correct the standby next hop and verify both branch VLANs across the backup.',
    cleanup(h, inc) {
      const primary = h.e.net.links[String(inc.data.primary)];
      if (primary && primary.status === 'damaged') primary.status = 'ok';
      h.invalidate();
    },
    solution: () => [cli(BRANCH.router, `no ip route ${REMOTE_NET} ${MASK24} ${WRONG_BACKUP_PEER}`,
      `ip route ${REMOTE_NET} ${MASK24} ${BACKUP_PEER} 200`)],
  },
  {
    id: 'ipv6-static-next-hop', name: 'IPv6: Wrong static next hop to the remote subnet', category: 'Routing',
    severity: 3, minDay: 2, weight: 0.8, detect: 'monitoring', workHoursOnly: true,
    response: { impact: 'branch', team: 'network', probes: [
      pathProbe('Check IPv4 to the remote workstation', BRANCH.admin, REMOTE_PC),
      { label: 'Trace IPv6 from Branch Admin', run(h) {
        const trace = traceIpv6(h.e, BRANCH.admin, IPV6_REMOTE);
        return { ok: trace.ok, detail: `${trace.hops.join(' → ')}. ${trace.detail}` };
      } },
      { label: 'Check the IPv6 transit neighbor', run(h) {
        const trace = traceIpv6(h.e, BRANCH.router, IPV6_PEER);
        return { ok: trace.ok, detail: trace.detail };
      } },
    ] },
    inject(h) {
      if (!branchReady(h)) return null;
      branchIpv6(h);
      const r1 = h.dev(BRANCH.router);
      const routes = r1.ios!.ipv6Routes!;
      const route = routes.find((route) => route.address === IPV6_PREFIX && route.prefix === 64 && route.nextHop === IPV6_PEER);
      if (!route || !traceIpv6(h.e, BRANCH.admin, IPV6_REMOTE).ok) return null;
      for (const id of [BRANCH.router, BRANCH.remote]) {
        const router = h.dev(id);
        amendStartup(router, (config) => {
          config.ios.ipv6Routes ??= structuredClone(router.ios!.ipv6Routes);
          for (const iface of config.ifaces) {
            const address = router.ifaces.find((candidate) => candidate.name === iface.name)?.ipv6;
            if (address) iface.ipv6 ??= { ...address };
          }
        });
      }
      route.nextHop = IPV6_WRONG_PEER;
      return { data: {}, affected: [BRANCH.admin, BRANCH.remotePc] };
    },
    alert: () => ({ title: 'Branch remote workstation answers IPv4 but times out on IPv6', symptom: 'BR-ADMIN reaches 172.20.200.10. The same remote workstation at 2001:db8:200::10 fails over IPv6.', area: 'Branch IPv6 network' }),
    resolved: (h) => traceIpv6(h.e, BRANCH.admin, IPV6_REMOTE).ok && ping(h, BRANCH.admin, REMOTE_PC).ok,
    whyNot: () => 'Verify round-trip connectivity from BR-ADMIN to BR-REMOTE on both address families.',
    hints: () => [
      'Compare ping 172.20.200.10 and ping -6 2001:db8:200::10 from BR-ADMIN.',
      'On BR-R1 check show ipv6 route and ping ipv6 2001:db8:ff::2. Compare the route with BR-R2’s transit address.',
      'Replace the static route for 2001:db8:200::/64 so the next hop is 2001:db8:ff::2.',
    ],
    manual: ['ipv6-static', 'routing'],
    rootCause: () => 'The IPv6 route pointed at an address with no responding neighbor. The IPv4 route stayed healthy.',
    fix: () => 'Replace the bad IPv6 next hop and verify reachability in both directions.',
    solution: () => [cli(BRANCH.router, `no ipv6 route ${IPV6_PREFIX}/64 ${IPV6_WRONG_PEER}`, `ipv6 route ${IPV6_PREFIX}/64 ${IPV6_PEER}`)],
  },
  {
    id: 'isp-intermittent-loss', name: 'ISP: Intermittent upstream packet loss', category: 'Performance',
    severity: 2, minDay: 2, weight: 0.7, detect: 'monitoring', workHoursOnly: true,
    response: { impact: 'site', team: 'isp', probes: [
      ISP_PROBES[0],
      { label: 'Collect six minutes of upstream samples', run(h) {
        const times = Array.from({ length: 6 }, (_, i) => Math.floor(h.now) - 5 + i);
        const losses = times.map((time) => providerLossAt(h.e.net.ispLoss, time));
        const current = ping(h, 'fw-edge', '8.8.8.8');
        return {
          ok: current.ok && losses.every((loss) => loss === 0),
          detail: `Provider-side loss by minute (oldest first): ${losses.map((loss) => Math.round(loss * 100) + '%').join(', ')}. Current external probe: ${current.ok ? current.lossPct + '% loss' : current.fwd.detail}.`,
        };
      } },
      ISP_PROBES[1],
    ] },
    inject(h) {
      const net = h.e.net;
      if (net.ispOutage || net.ispLoss || !ping(h, 'fw-edge', '8.8.8.8').ok) return null;
      net.ispLoss = { startedAt: Math.floor(h.now), repairAt: null };
      net.ispTicketOpen = false;
      return { data: {}, affected: Object.values(net.devices).filter((d) => !!d.ownerId).map((d) => d.id) };
    },
    alert: () => ({ title: 'Video calls freeze across several teams', symptom: 'External services lose packets in bursts. The edge-to-provider gateway remains reachable. Calls recover between bursts.', area: 'Office Internet circuit' }),
    resolved(h) {
      const fault = h.e.net.ispLoss;
      return fault?.repairAt != null && h.now >= fault.repairAt + 6 &&
        ['8.8.8.8', '1.1.1.1'].every((target) => {
          const result = ping(h, 'fw-edge', target);
          return result.ok && result.lossPct < 10;
        });
    },
    whyNot: () => 'Open the provider ticket, then wait for the repair and a full six-minute clean monitoring window.',
    hints: () => [
      'Run the local gateway test and the rolling upstream sample in the incident ticket.',
      'A healthy local gateway combined with repeated upstream loss points toward the provider.',
      'Escalate to the Internet Service Provider, include the recorded probes, and verify after one clean monitoring window.',
    ],
    manual: ['intermittent-loss', 'isp'],
    rootCause: () => 'The provider-side circuit dropped packets in repeating bursts beyond the responding local gateway.',
    fix: () => 'Escalate to the provider and verify a full clean window after the repair.',
    cleanup(h) { delete h.e.net.ispLoss; h.invalidate(); },
    solution: () => [{ act: 'isp-ticket', dev: 'isp-gw' }, { wait: 19 }],
  },
];
