import { makeRng, shuffle } from '../core/rng';
import type { NetEngine } from '../net/engine';

interface Objective {
  title: string;
  detail: string;
  test(engine: NetEngine): boolean;
}

const reachable = (title: string, source: string, destination: string, detail: string): Objective => ({
  title, detail,
  test: (engine) => {
    const result = engine.roundTrip(source, destination, 'icmp', 0, false);
    return result.ok && result.lossPct < 20;
  },
});

const service = (title: string, source: string, hostname: string, port: number, detail: string): Objective => ({
  title, detail,
  test: (engine) => {
    const result = engine.checkService(source, hostname, 'tcp', port);
    return result.ok && result.quality >= 0.7;
  },
});

const management = [
  reachable('Check Engineering switch management', 'noc-pc', '10.10.99.11', 'From NOC-PC, test the Engineering switch management address. Check VLAN 99 if the probe fails.'),
  reachable('Check Design and QA switch management', 'noc-pc', '10.10.99.12', 'From NOC-PC, test the Design and QA switch management address. Check VLAN 99 if the probe fails.'),
  reachable('Check Office switch management', 'noc-pc', '10.10.99.13', 'From NOC-PC, test the Office switch management address. Check VLAN 99 if the probe fails.'),
];

const wifi = ['ap-mtg', 'ap-lobby'].map((id): Objective => ({
  title: id === 'ap-mtg' ? 'Check meeting room Wi-Fi' : 'Check lobby Wi-Fi',
  detail: 'Confirm the access point radio is on, powered and linked. Check PoE or the uplink if the test fails.',
  test: (engine) => {
    const device = engine.dev(id);
    return !!device?.ap?.radioOn && engine.isUp(id) && engine.oper(device.ifaces[0]).up;
  },
}));

const orders: Objective[][] = [
  management,
  [service('Verify Finance ERP access', 'pc-fin-02', 'erp.corp.local', 443, 'Test the ERP at HTTPS port 443 from a Finance workstation. Check DNS, the Finance ACL and the application if the test fails.')],
  [
    { title: 'Validate internal DNS', detail: 'Resolve git.corp.local from NOC-PC and confirm the expected address 10.10.100.30.',
      test: (e) => e.resolve('noc-pc', 'git.corp.local').ip === '10.10.100.30' },
    { title: 'Validate the ERP DNS alias', detail: 'Resolve erp.corp.local from NOC-PC and confirm the expected address 10.10.100.40.',
      test: (e) => e.resolve('noc-pc', 'erp.corp.local').ip === '10.10.100.40' },
  ],
  wifi,
  [service('Check Design file sharing', 'pc-dsn-01', 'files.corp.local', 445, 'Test TCP 445 from a Design workstation. Check Samba and the routed path if the test fails.')],
  [reachable('Run the provider handoff check', 'fw-edge', '203.0.113.1', 'Ping the provider handoff from FW-EDGE. Check the WAN port and the provider device if the test fails.')],
  [service('Check Engineering Git HTTPS', 'pc-eng-02', 'git.corp.local', 443, 'Confirm the Engineering workstation reaches the internal Git service over HTTPS.')],
  [
    { title: 'Audit the office AP power budget', detail: 'Confirm AP-MTG and AP-LOBBY are both powered and forwarding. Inspect SW-OFFICE PoE if either test fails.',
      test: (e) => ['ap-mtg', 'ap-lobby'].every((id) => e.isUp(id) && e.oper(e.dev(id).ifaces[0]).up) },
  ],
  [
    { title: 'Check Engineering print service', detail: 'Verify the Engineering printer answers from NOC-PC and its queue is ready.',
      test: (e) => e.dev('prn-eng')?.printer?.status === 'ready' && e.roundTrip('noc-pc', '10.10.10.5', 'icmp', 0, false).ok },
    { title: 'Check Design print service', detail: 'Verify the Design printer answers from NOC-PC and its queue is ready.',
      test: (e) => e.dev('prn-dsgn')?.printer?.status === 'ready' && e.roundTrip('noc-pc', '10.10.20.5', 'icmp', 0, false).ok },
  ],
  [service('Verify QA staging HTTPS', 'pc-qa-01', 'staging.corp.local', 443, 'Test the staging site from QA. Check name resolution and the web service if the test fails.')],
  [reachable('Check public connectivity through the firewall', 'pc-eng-02', '8.8.8.8', 'Test a public destination from an Engineering PC. Check the default route, NAT and the WAN path if the test fails.')],
  [
    { title: 'Review backup scheduling', detail: 'Check SRV-BACKUP and confirm its cloud backup finishes before 07:00.',
      test: (e) => (e.dev('srv-backup')?.server?.backupWindow?.endHour ?? 24) <= 7 },
    { title: 'Review the domain controller services', detail: 'Confirm SRV-DC01 is online and its DNS and time services are running.',
      test: (e) => e.isUp('srv-dc01') && ['dns', 'ntp'].every((id) => e.dev('srv-dc01').server?.services.some((svc) => svc.id === id && svc.running)) },
  ],
  [
    { title: 'Audit a Finance workstation lease', detail: 'Check the Finance workstation uses DHCP, has a Finance VLAN address and reaches its gateway.',
      test: (e) => {
        const pc = e.dev('pc-fin-02');
        return !!pc?.host?.dhcp && !!e.primaryIf(pc)?.ip?.startsWith('10.10.40.') && e.roundTrip(pc.id, '10.10.40.1', 'icmp', 0, false).ok;
      } },
    { title: 'Audit an Engineering workstation lease', detail: 'Check the Engineering workstation uses DHCP, has an Engineering VLAN address and reaches its gateway.',
      test: (e) => {
        const pc = e.dev('pc-eng-02');
        return !!pc?.host?.dhcp && !!e.primaryIf(pc)?.ip?.startsWith('10.10.10.') && e.roundTrip(pc.id, '10.10.10.1', 'icmp', 0, false).ok;
      } },
  ],
  [
    service('Check external mail from Finance', 'pc-fin-02', 'outlook.office.com', 443, 'Verify the company mail service over TCP 443. Check DNS and the Internet edge if the test fails.'),
    service('Check external design tools', 'pc-dsn-01', 'figma.com', 443, 'Verify the design team reaches Figma over TCP 443. Check public DNS, routing and the firewall policy if the test fails.'),
  ],
  [
    { title: 'Audit the WAN security policy', detail: 'Verify OUTSIDE-IN allows the customer HTTPS rule, blocks unsolicited SSH and stays attached to the WAN interface.',
      test: (e) => {
        const packet = { src: '198.51.100.8', dst: '203.0.113.2', proto: 'tcp', port: 443 };
        const fw = e.dev('fw-edge');
        return e.iface(fw.id, 'GigabitEthernet0/0/0')?.aclIn === 'OUTSIDE-IN' &&
          !e.aclDenies(fw, 'OUTSIDE-IN', packet, false) &&
          !!e.aclDenies(fw, 'OUTSIDE-IN', { ...packet, port: 22 }, false);
      } },
  ],
  [
    { title: 'Check free space on the Git server', detail: 'Confirm SRV-GIT uses less than 90% of its disk. Use the server panel or Linux disk tools if the test fails.',
      test: (e) => (e.dev('srv-git')?.server?.diskUsedPct ?? 100) < 90 && e.isUp('srv-git') },
    { title: 'Check free space on the application server', detail: 'Confirm SRV-APP uses less than 90% of its disk. Inspect the server if the test fails.',
      test: (e) => (e.dev('srv-app')?.server?.diskUsedPct ?? 100) < 90 && e.isUp('srv-app') },
  ],
];

export function workOrderKey(index: number, seed: number): string {
  const round = Math.floor(index / orders.length);
  const sequence = shuffle(makeRng(seed ^ 0x72bbcb), orders.map((_, family) => family));
  const family = sequence[(index + round * 3) % orders.length];
  return family + '/' + (round % orders[family].length);
}

export function workOrder(key: string): Objective | undefined {
  const [family, target] = key.split('/').map(Number);
  return orders[family]?.[target];
}
