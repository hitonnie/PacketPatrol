import type { Incident } from '../sim/types';
import type { ScenarioHost } from './types';

export const IMPACT = {
  endpoint: 'One desk or device',
  group: 'One team or VLAN',
  site: 'Several teams at HQ',
  branch: 'A branch office',
  monitoring: 'Monitoring only',
  none: 'No user impact',
} as const;

export const TEAMS = {
  local: 'Handle within the NOC',
  network: 'Network Engineering',
  systems: 'Systems and Applications',
  isp: 'Internet Service Provider',
  security: 'Security Operations',
  field: 'Field Support',
} as const;

export type Impact = keyof typeof IMPACT;
export type Team = keyof typeof TEAMS;

export interface Probe {
  label: string;
  run(h: ScenarioHost, inc: Incident): { ok: boolean; detail: string };
}

export interface ResponsePlan {
  impact: Impact | ((h: ScenarioHost, inc: Incident) => Impact);
  team: Team;
  probes?: Probe[];
}

export interface ResponseReport {
  impact?: Impact;
  team?: Team;
  handoff?: { t: number; observations: number };
  notes?: string;
  evidence: { label: string; t: number; ok: boolean; detail: string }[];
  expected?: { impact: Impact; team: Team };
  points?: { impact: number; evidence: number; escalation: number; recovery: number };
}

export function pathProbe(label: string, source: string, destination: string): Probe {
  return {
    label,
    run(h) {
      const result = h.e.roundTrip(source, destination, 'icmp', 0, false);
      const path = result.fwd.hops.map((hop) => h.dev(hop.dev)?.name ?? hop.dev).join(' → ');
      return {
        ok: result.ok && result.lossPct < 20,
        detail: `${source} → ${destination}: ${result.ok ? `${result.lossPct}% loss, ${result.latencyMs} ms` : result.rev?.detail || result.fwd.detail}${path ? ` (${path})` : ''}`,
      };
    },
  };
}

export const ISP_PROBES = [
  pathProbe('Ping the provider gateway', 'fw-edge', '203.0.113.1'),
  pathProbe('Probe beyond the provider gateway', 'fw-edge', '8.8.8.8'),
];

const baseline: Probe = {
  label: 'Check a workstation outside the report',
  run(h, inc) {
    const pc = Object.values(h.e.net.devices).find((d) => d.kind === 'pc' && d.ownerId && !inc.affectedDevs.includes(d.id));
    if (!pc) return ISP_PROBES[0].run(h, inc);
    const ok = h.hostHealthy(pc.id);
    return { ok, detail: `${pc.name}: ${ok ? 'business services reachable' : 'business services degraded'}` };
  },
};

const reportChecks: Probe = {
  label: 'Check devices in the report',
  run(h, inc) {
    const devices = inc.affectedDevs.map((id) => h.dev(id)).filter(Boolean);
    if (!devices.length) return ISP_PROBES[1].run(h, inc);
    const healthy = devices.filter((dev) => dev.ownerId ? h.hostHealthy(dev.id) : h.e.isUp(dev.id)).length;
    return { ok: healthy === devices.length, detail: `${healthy} of ${devices.length} reported devices passed the health check.` };
  },
};

export function responsePlan(def: { security?: boolean; category: string; response?: ResponsePlan }, inc: Incident): ResponsePlan {
  if (def.response) return def.response;
  const team = def.security ? 'security'
    : def.category === 'Services' || def.category === 'DNS' ? 'systems'
      : def.category === 'Physical' ? 'field' : def.category === 'Addressing' ? 'local' : 'network';
  const impact = inc.affectedDevs.some((id) => id.startsWith('branch-')) ? 'branch'
    : inc.affectedDevs.length === 0 ? 'none'
      : inc.affectedDevs.length === 1 ? 'endpoint'
        : inc.affectedDevs.length >= 10 ? 'site' : 'group';
  return { impact, team };
}

export function probesFor(plan: ResponsePlan): Probe[] {
  return plan.probes ?? [reportChecks, baseline];
}
