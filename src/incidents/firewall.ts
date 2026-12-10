import { pick } from '../core/rng';
import type { AclEntry } from '../net/model';
import type { Incident } from '../sim/types';
import { pathProbe } from './response';
import type { ScenarioDef, ScenarioHost, SolutionStep } from './types';

const FIREWALL = 'fw-edge';
const INSIDE = 'INSIDE-OUT';
const OUTSIDE = 'OUTSIDE-IN';
const DC = '10.10.100.10';

const webTargets = [
  { source: 'pc-eng-02', network: '10.10.10.0', vlan: 10, host: 'github.com', ip: '140.82.112.3', team: 'Engineering' },
  { source: 'pc-dsn-01', network: '10.10.20.0', vlan: 20, host: 'figma.com', ip: '151.101.1.164', team: 'Design' },
] as const;

function targetFor(inc: Incident) {
  return webTargets[Number(inc.data.target)] ?? webTargets[0];
}

function policyHealthy(h: ScenarioHost): boolean {
  const fw = h.dev(FIREWALL);
  if (h.e.iface(FIREWALL, 'GigabitEthernet0/0/1')?.aclIn !== INSIDE ||
      h.e.iface(FIREWALL, 'GigabitEthernet0/0/0')?.aclIn !== OUTSIDE) return false;
  if (!fw.ios?.acls.some((acl) => acl.name === INSIDE)) return false;
  const outsideSsh = { src: '198.51.100.8', dst: '203.0.113.2', proto: 'tcp', port: 22 };
  const untrustedOutbound = { src: '192.0.2.8', dst: '140.82.112.3', proto: 'tcp', port: 443 };
  return !!h.e.aclDenies(fw, OUTSIDE, outsideSsh, false) &&
    !h.e.aclDenies(fw, OUTSIDE, { ...outsideSsh, port: 443 }, false) &&
    !!h.e.aclDenies(fw, INSIDE, untrustedOutbound, false);
}

function injectDeny(h: ScenarioHost, proto: 'tcp' | 'udp', source: string, wildcard: string, destination: string | null, port: number) {
  const acl = h.dev(FIREWALL).ios!.acls.find((list) => list.name === INSIDE);
  if (!acl || !policyHealthy(h)) return null;
  const seq = [9, 8, 7, 6, 5].find((number) => acl.entries.every((entry) => entry.seq !== number));
  if (!seq) return null;
  const entry: AclEntry = {
    seq, action: 'deny', proto, src: { any: false, ip: source, wildcard }, srcPort: null,
    dst: destination ? { any: false, ip: destination, wildcard: '0.0.0.0' } : { any: true, ip: '0.0.0.0', wildcard: '255.255.255.255' },
    dstPort: { op: 'eq', ports: [port] }, log: true, hits: 0,
  };
  acl.entries.push(entry);
  acl.entries.sort((a, b) => a.seq - b.seq);
  h.invalidate();
  return seq;
}

function undoDeny(inc: Incident): SolutionStep[] {
  return [{ cli: FIREWALL, cmds: ['enable', 'configure terminal', 'ip access-list extended INSIDE-OUT', 'no ' + inc.data.seq, 'end'] }];
}

function dnsHealthy(h: ScenarioHost): boolean {
  return h.e.resolve('noc-pc', 'github.com').ip === webTargets[0].ip &&
    h.e.resolve('noc-pc', 'git.corp.local').ip === '10.10.100.30';
}

export const FIREWALL_SCENARIOS: ScenarioDef[] = [
  {
    id: 'fw-team-web-deny', name: 'Firewall blocks one team’s SaaS app', category: 'ACL/NAT',
    severity: 3, minDay: 1, weight: 1, detect: 'users', workHoursOnly: true,
    response: { impact: 'group', team: 'security', probes: [
      {
        label: 'Test HTTPS from the reported team',
        run(h, inc) {
          const target = targetFor(inc);
          const path = h.e.roundTrip(target.source, target.ip, 'tcp', 443, false);
          return { ok: path.ok, detail: path.ok ? target.host + ' HTTPS reachable' : path.fwd.detail };
        },
      },
      pathProbe('Test Internet reachability from NOC', 'noc-pc', '8.8.8.8'),
    ] },
    inject(h) {
      const targets = webTargets.filter((target) => h.e.checkService(target.source, target.host, 'tcp', 443).ok);
      if (!targets.length) return null;
      const target = pick(h.rng, targets);
      const seq = injectDeny(h, 'tcp', target.network, '0.0.0.255', target.ip, 443);
      if (!seq) return null;
      return { data: { seq, target: webTargets.indexOf(target) }, affected: h.hostsInVlan(target.vlan).filter((device) => device.ownerId).map((d) => d.id) };
    },
    alert(_h, inc) {
      const target = targetFor(inc);
      return { title: target.team + ' cannot open ' + target.host, area: target.team, symptom: 'The team reports an HTTPS timeout. Internal tools and other websites still load.' };
    },
    resolved(h, inc) {
      const target = targetFor(inc);
      return policyHealthy(h) && h.e.checkService(target.source, target.host, 'tcp', 443).ok;
    },
    whyNot: () => 'Restore HTTPS for the affected team and keep both firewall policies attached.',
    hints: (inc) => [
      'Record HTTPS failure from the affected VLAN and a successful baseline test.',
      'On FW-EDGE, inspect the inbound policy on Gi0/0/1 and the hit counters in INSIDE-OUT.',
      'Remove sequence ' + inc.data.seq + ' from INSIDE-OUT. Retest HTTPS and leave both ACLs bound.',
    ],
    manual: ['firewall-policy', 'acl', 'nat'],
    rootCause: (inc) => 'An early INSIDE-OUT deny matched TCP 443 from ' + targetFor(inc).team + ' to ' + targetFor(inc).host + '.',
    fix: () => 'Restored the approved HTTPS path and verified the inbound protections.',
    solution: undoDeny,
  },
  {
    id: 'fw-dns-egress', name: 'Firewall blocks DNS forwarding', category: 'ACL/NAT',
    severity: 2, minDay: 2, weight: 1, detect: 'monitoring', workHoursOnly: true,
    response: { impact: 'site', team: 'security', probes: [
      {
        label: 'Compare internal and public DNS',
        run(h) {
          const local = h.e.resolve('noc-pc', 'git.corp.local');
          const publicName = h.e.resolve('noc-pc', 'github.com');
          return { ok: local.ok && publicName.ok, detail: 'Internal: ' + (local.ip ?? local.detail) + '. Public: ' + (publicName.ip ?? publicName.detail) };
        },
      },
      pathProbe('Ping the upstream resolver by IP', 'srv-dc01', '8.8.8.8'),
    ] },
    inject(h) {
      if (!dnsHealthy(h)) return null;
      const seq = injectDeny(h, 'udp', DC, '0.0.0.0', null, 53);
      if (!seq) return null;
      return { data: { seq }, affected: Object.values(h.e.net.devices).filter((device) => device.ownerId && device.host).map((device) => device.id) };
    },
    alert: () => ({ title: 'Public names fail across the office', area: 'Head office', symptom: 'Internal hostnames still resolve. Public lookups fail even though the DNS server reaches upstream resolver IPs.' }),
    resolved: (h) => policyHealthy(h) && dnsHealthy(h),
    whyNot: () => 'Run a public DNS lookup through SRV-DC01 and keep both firewall policies in place.',
    hints: (inc) => [
      'Compare a lookup for git.corp.local with one for github.com from NOC-PC.',
      'Check UDP 53 from SRV-DC01 to both upstream resolvers. An ICMP ping tests a different protocol.',
      'Remove sequence ' + inc.data.seq + ' from INSIDE-OUT on FW-EDGE. Retest both names.',
    ],
    manual: ['firewall-policy', 'dns', 'acl'],
    rootCause: () => 'An outbound policy change blocked UDP 53 from the internal DNS server to its upstream resolvers.',
    fix: () => 'Restored the DNS forwarding path and verified both internal and public DNS.',
    solution: undoDeny,
  },
];
