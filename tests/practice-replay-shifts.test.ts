import { describe, expect, it, vi } from 'vitest';
import { MIN_PER_DAY } from '../src/core/time';
import { SCENARIOS, scenarioById } from '../src/incidents/scenarios';
import { Game } from '../src/sim/game';

const { writeSave } = vi.hoisted(() => ({ writeSave: vi.fn(() => true) }));
vi.mock('../src/core/platform', () => ({ desktop: { writeSave } }));

const opts = { tutorial: false, reproducible: true, hintMode: 'earned' } as const;
const linkedMorning = 2 * MIN_PER_DAY + 630;

function tick(game: Game, time: number): void {
  game.s.t = time;
  game.minuteTick();
}

describe('Practice Lab', () => {
  it.each(SCENARIOS.map((scenario) => [scenario.name, scenario] as const))('opens %s in isolation', (_name, scenario) => {
    const lab = Game.createPractice(12345, scenario, false)!;
    expect(lab.openIncidents()[0]?.scenario).toBe(scenario.id);
    expect(lab.s.tasks).toHaveLength(0);
  });

  it('retries a seed consistently and never overwrites the career save', () => {
    writeSave.mockClear();
    expect(Game.create(99, opts).save()).toBe(true);
    const scope = scenarioById('port-shutdown')!;
    const lab = Game.createPractice(99, scope, false)!;
    const retry = Game.createPractice(lab.s.seed, scope, false)!;
    expect(retry.openIncidents()[0]?.data).toEqual(lab.openIncidents()[0]?.data);
    expect(lab.save()).toBe(false);
    expect(writeSave).toHaveBeenCalledTimes(1);
    tick(lab, linkedMorning);
    expect(lab.s.incidents).toHaveLength(1);
  });
});

describe('Packet Replay', () => {
  it('replays a probe after the live animation clears without repeating the command', () => {
    const game = Game.create(12345, opts);
    game.capturePackets(() => game.getShell('noc-pc')!.run('ping 8.8.8.8'));
    const packet = game.packetHistory.at(-1)!;
    expect(packet.replyEnd).toBeDefined();
    expect(packet.requestSource).toBe('NOC-PC');
    game.packetExchanges.length = 0;
    const commands = game.s.stats.commands;
    game.replayPacket(packet);
    expect(game.packetReplay?.exchange).toBe(packet.exchange);
    expect(game.s.stats.commands).toBe(commands);
  });
});

describe('Linked shifts and upgrade results', () => {
  it('groups separate staff reports on a single ticket across a save reload', () => {
    const game = Game.create(12345, opts);
    tick(game, linkedMorning);
    const incident = game.openIncidents().find((item) => item.data.linkedShift)!;
    expect(incident.scenario).toBe('backup-congestion');
    tick(game, linkedMorning + 2);
    const resumed = new Game(JSON.parse(game.serialize()));
    tick(resumed, linkedMorning + 10);
    tick(resumed, linkedMorning + 18);
    tick(resumed, linkedMorning + 19);
    const mail = resumed.s.inbox.filter((item) => item.incidentId === incident.id && item.kind === 'report');
    expect(new Set(mail.map((item) => item.subject))).toEqual(new Set([
      'Client calls keep freezing', 'Uploads barely move', 'Cloud portal too slow to submit',
    ]));
    expect(resumed.s.incidents.filter((item) => item.data.linkedShift)).toHaveLength(1);
  });

  it('records verified standby WAN and redundant uplink service during faults', () => {
    const game = Game.create(12345, opts);
    game.s.budget = 10000;
    game.s.director.nextAt = Number.MAX_SAFE_INTEGER;
    expect(game.buy('redundant-uplinks').ok).toBe(true);
    expect(game.buy('lte-backup').ok).toBe(true);
    tick(game, 9 * 60);
    expect(game.startPractice(scenarioById('uplink-failure')!)).toBe(true);
    expect(game.startPractice(scenarioById('isp-outage')!)).toBe(true);
    tick(game, 9 * 60 + 5);
    expect(game.s.shiftUpgradeResults?.map((result) => result.id)).toEqual(['redundant-uplinks', 'lte-backup']);
  });

  it('measures a protected backup and adds the result to the saved shift report', () => {
    const game = Game.create(12345, opts);
    game.s.budget = 2000;
    expect(game.buy('backup-limit').ok).toBe(true);
    tick(game, linkedMorning);
    expect(game.s.net.flows.some((flow) => flow.id === 'shift-backup')).toBe(true);
    expect(game.s.incidents.some((item) => item.data.linkedShift)).toBe(false);
    tick(game, linkedMorning + 5);
    expect(game.s.shiftUpgradeResults?.some((result) => result.id === 'backup-limit')).toBe(true);
    const resumed = new Game(JSON.parse(game.serialize()));
    tick(resumed, linkedMorning + 25);
    expect(resumed.s.net.flows.some((flow) => flow.id === 'shift-backup')).toBe(false);
    tick(resumed, 2 * MIN_PER_DAY + 1110);
    expect(resumed.s.days.at(-1)?.upgradeResults).toEqual([expect.objectContaining({ id: 'backup-limit' })]);
    expect(resumed.s.manager.some((message) => message.subject === 'Upgrade results for day 3')).toBe(true);
  });
});
