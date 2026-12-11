import { describe, expect, it } from 'vitest';
import { workOrder, workOrderKey } from '../src/content/workOrders';
import { scenarioById } from '../src/incidents/scenarios';
import { Game } from '../src/sim/game';

function office(seed = 12345): Game {
  const game = Game.create(seed, { tutorial: false, reproducible: true, hintMode: 'earned' });
  game.s.director.nextAt = Infinity;
  return game;
}

describe('career funding and shop', () => {
  it('starts lean, pays each shift once and scales funds with confidence and rank', () => {
    const game = office();
    expect(game.s.budget).toBe(750);
    game.s.satisfaction = 30;
    const juniorLow = game.budgetAward(500);
    game.s.satisfaction = 80;
    const juniorHigh = game.budgetAward(500);
    expect(juniorHigh).toBeGreaterThan(juniorLow);
    game.s.score = 2500;
    const allowance = game.budgetAward(500);
    expect(allowance).toBeGreaterThan(juniorHigh);
    game.s.t = 1110;
    game.minuteTick();
    expect(game.s.budget).toBe(750 + allowance);
    game.s.t++;
    game.minuteTick();
    expect(game.s.budget).toBe(750 + allowance);
    game.s.t = 5 * 1440 + 1110;
    game.minuteTick();
    expect(game.s.budget).toBe(750 + allowance);
  });

  it('pays for healthy shift checks and a verified incident once, with fresh checks on later days', () => {
    const game = office();
    const initial = game.s.tasks.filter((task) => task.check === 'work-order');
    expect(initial).toHaveLength(2);
    const budget = game.s.budget;
    expect(game.runWorkOrder(initial[0].id).ok).toBe(true);
    expect(game.s.budget).toBe(budget + initial[0].payout!);
    expect(game.runWorkOrder(initial[0].id).ok).toBe(false);
    expect(game.s.budget).toBe(budget + initial[0].payout!);
    game.s.t = 7 * 1440;
    game.minuteTick();
    const next = game.s.tasks.filter((task) => task.check === 'work-order' && task.t === game.now);
    expect(next).toHaveLength(2);
    expect(next.some((task) => initial.some((prior) => task.title === prior.title))).toBe(false);

    const fault = scenarioById('fw-team-web-deny')!;
    expect(game.startPractice(fault)).toBe(true);
    const incident = game.openIncidents()[0];
    game.runSolution(fault.solution(incident, game));
    const beforeRepair = game.s.budget;
    expect(game.verifyIncident(incident.id).ok).toBe(true);
    expect(incident.payout).toBeGreaterThan(0);
    expect(game.verifyIncident(incident.id).ok).toBe(false);
    expect(game.s.budget).toBe(beforeRepair + incident.payout!);
  });

  it('offers varied shift checks which pass on the healthy office', () => {
    const game = office();
    const keys = Array.from({ length: 48 }, (_, index) => workOrderKey(index, game.s.seed));
    expect(new Set(keys.map((key) => key.split('/')[0])).size).toBe(16);
    expect(new Set(keys).size).toBeGreaterThan(20);
    for (const key of new Set(keys)) {
      const order = workOrder(key)!;
      expect(order.test(game.e), order.title).toBe(true);
    }
  });

  it('stocks real spare parts and applies device and provider upgrades', () => {
    const game = office();
    expect(game.buy('edge-firewall').ok).toBe(false);
    expect(game.buy('rack-spares').ok).toBe(true);
    expect(game.s.inventory).toMatchObject({ cable: 6, fiber: 2, psu: 2 });
    game.s.budget = 10000;
    const policy = game.dev('fw-edge').ios!.acls;
    expect(game.buy('edge-firewall').ok).toBe(true);
    expect(game.dev('fw-edge').ios!.acls).toBe(policy);
    expect(game.s.net.firewallCapacity).toBe(2);
    expect(game.buy('isp-750').ok).toBe(true);
    expect(game.buy('isp-1g').ok).toBe(true);
    expect(game.s.net.ispMbps).toBe(1000);
    expect(game.buy('lte-150').ok).toBe(true);
    expect(game.hasUpgrade('lte-backup')).toBe(true);
    expect(game.buy('lte-backup').ok).toBe(false);
    expect(game.s.net.standbyMbps).toBe(150);
    expect(game.buy('isp-priority').ok).toBe(true);
    game.s.net.ispLoss = { startedAt: game.now, repairAt: null };
    expect(game.performAction('isp-gw', 'isp-ticket').ok).toBe(true);
    expect(game.s.net.ispLoss.repairAt).toBe(game.now + 6);
  });
});

describe('packet display paths', () => {
  it('captures request and reply cable paths for player probes and tracks background load separately', () => {
    const game = office();
    const source = 'noc-pc';
    const test = () => game.e.roundTrip(source, '8.8.8.8', 'icmp', 0, false);
    const baseline = test();
    expect(game.packetExchanges).toHaveLength(0);
    expect(baseline.ok).toBe(true);
    game.capturePackets(() => game.getShell(source)!.run('ping 8.8.8.8'));
    const exchange = game.packetExchanges.at(-1)!.exchange;
    expect(exchange.request).toMatchObject({ source, links: baseline.fwd.links, end: 'isp-gw' });
    expect(exchange.reply).toMatchObject({ source: 'isp-gw', links: baseline.rev!.links, end: source });
    expect(exchange.request.links.length).toBeGreaterThan(2);
    for (const leg of [exchange.request, exchange.reply!]) {
      let current = leg.source;
      for (const id of leg.links) {
        const link = game.s.net.links[id];
        expect([link.a.dev, link.b.dev]).toContain(current);
        current = link.a.dev === current ? link.b.dev : link.a.dev;
      }
      expect(current).toBe(leg.end);
    }
    game.e.minuteTick([{ src: source, dstIp: '140.82.112.3', mbps: 10 }]);
    expect(game.e.backgroundPackets).toHaveLength(1);
    expect(game.e.backgroundPackets[0].links).toEqual(exchange.request.links);
    const wan = game.e.wanLinks()[0];
    expect(game.e.linkLoad.get(wan)).toBe(10);
    game.capturePackets(() => game.getShell(source)!.run('ping 52.96.165.18'));
    const dropped = game.packetExchanges.at(-1)!.exchange;
    expect(dropped.request).toMatchObject({ failed: true, end: 'isp-gw' });
    expect(dropped.reply).toBeUndefined();
    expect(game.e.onPacket).toBeNull();
  });
});

describe('work pressure and staff inbox', () => {
  function staffedOffice(minute: number, demo = false): Game {
    const game = Game.create(12345, { tutorial: false, reproducible: true, hintMode: 'earned', demo });
    game.s.director.nextAt = Infinity;
    game.s.t = minute;
    for (const employee of game.s.employees) {
      employee.present = true;
      employee.state = 'working';
    }
    return game;
  }

  it('drops productivity and confidence during an outage, with slower rank loss and recovery after verification', () => {
    const game = staffedOffice(9 * 60);
    game.s.score = 800;
    const fault = scenarioById('dns-service-down')!;
    expect(game.startPractice(fault)).toBe(true);
    for (let i = 0; i < 30; i++) {
      game.s.t++;
      game.minuteTick();
    }
    const productivity = game.s.productivity;
    const confidence = game.s.satisfaction;
    expect(productivity).toBeLessThan(75);
    expect(confidence).toBeLessThan(70);
    expect(game.s.score).toBeLessThan(800);
    expect(game.s.score).toBeGreaterThanOrEqual(788);
    const incident = game.openIncidents().find((item) => item.scenario === fault.id)!;
    const points = game.s.score;
    game.runSolution(fault.solution(incident, game));
    expect(game.verifyIncident(incident.id).ok).toBe(true);
    expect(game.s.score).toBe(points + incident.score);
    expect(game.s.satisfaction).toBeGreaterThan(confidence);
    for (let i = 0; i < 15; i++) {
      game.s.t++;
      game.minuteTick();
    }
    expect(game.s.productivity).toBeGreaterThan(productivity);
  });

  it('penalizes missed shift checks without draining points before the deadline window', () => {
    const game = staffedOffice(9 * 60);
    // Hold staffing steady across the clock jump to isolate work-order pressure.
    for (const employee of game.s.employees) {
      employee.leave = 18 * 60 + 30;
      employee.nextDecision = employee.leave;
    }
    game.s.meetings = [];
    game.s.score = 100;
    game.minuteTick();
    expect(game.s.score).toBe(100);
    const before = game.s.satisfaction;
    game.s.t = 18 * 60;
    game.minuteTick();
    expect(game.s.satisfaction).toBeLessThan(before);
    expect(game.s.score).toBeGreaterThanOrEqual(94);
    expect(game.s.score).toBeLessThan(100);
  });

  it('awards more points for quick verified work than for the same late repair', () => {
    const repair = (elapsed: number) => {
      const game = staffedOffice(9 * 60, true);
      const fault = scenarioById('port-shutdown')!;
      expect(game.startPractice(fault)).toBe(true);
      const incident = game.openIncidents()[0];
      incident.slaElapsed = elapsed;
      game.runSolution(fault.solution(incident, game));
      expect(game.verifyIncident(incident.id).ok).toBe(true);
      expect(game.s.score).toBe(incident.score);
      return incident.score;
    };
    expect(repair(5)).toBeGreaterThan(repair(120));
    expect(repair(120)).toBeGreaterThan(0);
  });

  it('sends staff chat and a real equipment lead without duplicating the lead after a reload', () => {
    const game = staffedOffice(8 * 60 + 20, true);
    game.minuteTick();
    const greeting = game.s.inbox.find((item) => item.kind === 'chat');
    expect(greeting?.from).toBeTruthy();
    expect(greeting?.incidentId).toBeNull();

    game.s.t = 9 * 60;
    game.s.director.nextAt = Number.MAX_SAFE_INTEGER;
    const fault = scenarioById('smb-crash')!;
    expect(game.startPractice(fault)).toBe(true);
    const incident = game.openIncidents().find((item) => item.scenario === fault.id)!;
    game.minuteTick();
    const upgrade = game.s.inbox.find((item) => item.kind === 'upgrade');
    expect(upgrade).toMatchObject({ incidentId: incident.id, upgradeId: 'nms' });

    const resumed = new Game(JSON.parse(game.serialize()), true);
    resumed.s.t += 30;
    resumed.minuteTick();
    expect(resumed.s.inbox.filter((item) => item.kind === 'upgrade')).toHaveLength(1);
  });
});
