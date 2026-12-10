export interface ShopItem {
  id: string;
  name: string;
  category: 'Spares' | 'Devices' | 'Internet & ISP' | 'Network upgrades' | 'Security' | 'Services & training';
  price: number;
  kind: 'consumable' | 'upgrade';
  qty?: number;
  stock?: Record<string, number>;
  desc: string;
  effect: string;
}

export const SHOP: ShopItem[] = [
  { id: 'cable', name: 'Cat6 patch cables (3-pack)', category: 'Spares', price: 45, kind: 'consumable', qty: 3, desc: 'Pre-terminated copper patch leads for desks and racks.', effect: 'Needed to replace damaged or degraded copper cables.' },
  { id: 'fiber', name: 'Fiber patch + 1000BASE-SX SFP', category: 'Spares', price: 240, kind: 'consumable', qty: 1, desc: 'LC-LC multimode patch lead and a matching optic.', effect: 'Repairs a failed fiber uplink (cable or optic).' },
  { id: 'psu', name: 'Desktop power supply', category: 'Spares', price: 95, kind: 'consumable', qty: 1, desc: 'Replacement PSU for OptiPlex/Precision desktops and printers.', effect: 'Fixes a device with a failed power supply.' },
  { id: 'desk-spares', name: 'Desk repair kit', category: 'Spares', price: 170, kind: 'consumable', stock: { cable: 6, psu: 1 }, desc: 'Two packs of Cat6 leads and a desktop power supply.', effect: 'Adds 6 copper cables and 1 power supply to your repair stock.' },
  { id: 'fiber-pair', name: 'Uplink spares (2-pack)', category: 'Spares', price: 425, kind: 'consumable', stock: { fiber: 2 }, desc: 'Two sets of fiber patch leads and matching optics.', effect: 'Adds 2 fiber repair kits to your stock.' },
  { id: 'rack-spares', name: 'Shift repair kit', category: 'Spares', price: 310, kind: 'consumable', stock: { cable: 3, fiber: 1, psu: 1 }, desc: 'A mixed kit for the next shift.', effect: 'Adds 3 copper cables, 1 fiber kit and 1 power supply.' },
  { id: 'isp-750', name: 'Primary Internet circuit (750 Mb/s)', category: 'Internet & ISP', price: 950, kind: 'upgrade', desc: 'A mid-tier upgrade from the starting 500 Mb/s circuit.', effect: 'Raises the primary circuit to 750 Mb/s.' },
  { id: 'isp-priority', name: 'ISP priority support', category: 'Internet & ISP', price: 850, kind: 'upgrade', desc: 'A faster repair queue for provider tickets.', effect: 'Cuts intermittent-fault repair from 12 to 6 minutes and outage repair to 12–22 minutes after filing.' },
  { id: 'lte-150', name: '5G standby WAN (150 Mb/s)', category: 'Internet & ISP', price: 1800, kind: 'upgrade', desc: 'Standby service with its own cellular link.', effect: 'Keeps the office online during primary ISP outages at up to 150 Mb/s.' },
  { id: 'ap-refresh', name: 'Efficient Wi-Fi 6 access points', category: 'Devices', price: 1050, kind: 'upgrade', desc: 'Replaces the existing office access point hardware and keeps its settings.', effect: 'Extends radio range by 15% and reduces PoE draw by 6 watts per AP.' },
  { id: 'edge-firewall', name: 'Higher-capacity edge firewall', category: 'Devices', price: 1900, kind: 'upgrade', desc: 'Replaces FW-EDGE hardware and keeps its rules, NAT and routes.', effect: 'Doubles the simulated flood-processing capacity of the edge firewall.' },
  { id: 'backup-limit', name: 'Backup bandwidth controls', category: 'Network upgrades', price: 780, kind: 'upgrade', desc: 'Adds a rate limit to cloud backup jobs on the office WAN.', effect: 'Caps backup jobs at 20% of the primary circuit to protect normal traffic.' },
  { id: 'noc-coaching', name: 'NOC coaching plan', category: 'Services & training', price: 520, kind: 'upgrade', desc: 'A standing training plan for career shifts.', effect: 'Adds one hint token at each weekday shift report.' },
  { id: 'ups', name: 'UPS for server room & IDF cabinets', category: 'Network upgrades', price: 2400, kind: 'upgrade', desc: 'Line-interactive UPS units with 20 minutes of runtime.', effect: 'Short power blips no longer reboot switches, the firewall or servers.' },
  { id: 'redundant-uplinks', name: 'Redundant fiber uplinks (all IDFs)', category: 'Network upgrades', price: 1800, kind: 'upgrade', desc: 'A second fiber run and optic from each access switch to the core.', effect: 'Spanning tree fails over automatically if a primary uplink dies.' },
  { id: 'isp-1g', name: 'Internet circuit upgrade: 500 Mb/s → 1 Gb/s', category: 'Internet & ISP', price: 3000, kind: 'upgrade', desc: 'Upgrade the ISP circuit (one-off fee for this campaign).', effect: 'Doubles Internet capacity; congestion is far less likely.' },
  { id: 'lte-backup', name: 'LTE backup WAN', category: 'Internet & ISP', price: 1200, kind: 'upgrade', desc: '5G/LTE failover router behind the firewall.', effect: 'During an ISP outage the office stays online at reduced speed.' },
  { id: 'poe-injectors', name: 'PoE+ injectors for SW-OFFICE APs', category: 'Network upgrades', price: 180, kind: 'upgrade', desc: 'Mid-span injectors for AP-MTG and AP-LOBBY.', effect: 'Those APs no longer depend on SW-OFFICE\'s small PoE budget.' },
  { id: 'sw-office-upgrade', name: 'Replace SW-OFFICE with a C9200-24P', category: 'Devices', price: 2600, kind: 'upgrade', desc: 'Same configuration, 370 W PoE budget instead of 110 W.', effect: 'Ends PoE budget problems on the office switch.' },
  { id: 'nms', name: 'Network monitoring suite (NMS)', category: 'Services & training', price: 1500, kind: 'upgrade', desc: 'SNMP polling, link utilisation and device health dashboards.', effect: 'Unlocks the utilisation overlay and device health map; outages are detected sooner.' },
  { id: 'ids', name: 'IDS/IPS threat subscription', category: 'Security', price: 2500, kind: 'upgrade', desc: 'Signature updates and threat-intel feeds for the edge firewall.', effect: 'Security alerts name the affected host and switch port; known C2 hosts are auto-blocked.' },
  { id: 'edr', name: 'EDR licences (all endpoints)', category: 'Security', price: 2000, kind: 'upgrade', desc: 'Endpoint detection & response agent on every PC and laptop.', effect: 'Remote host isolation, faster scans and re-images; fewer malware infections.' },
  { id: 'ddos', name: 'Upstream DDoS scrubbing service', category: 'Security', price: 2200, kind: 'upgrade', desc: 'ISP-side volumetric attack filtering.', effect: 'Denial-of-service floods are filtered before they reach your circuit.' },
  { id: 'training', name: 'CCNA bootcamp for the IT team', category: 'Services & training', price: 600, kind: 'upgrade', desc: 'A week of hands-on routing & switching training.', effect: '+4 hint tokens and +5 manager confidence.' },
];

export const START_INVENTORY: Record<string, number> = { cable: 3, fiber: 1, psu: 1 };
