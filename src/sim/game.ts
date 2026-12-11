/**
 * Game: owns the simulation state and orchestrates the subsystems
 * (network engine, employees, incident director, economy, persistence).
 * The UI reads `game.s` and calls the public action methods.
 */
import { IMPACT, TEAMS, probesFor, responsePlan, type Impact, type Team } from '../incidents/response';
import { money } from '../core/money';
import { desktop } from '../core/platform';
import { chance, hash, int, makeRng, next, pick, range, type RngState, weighted } from '../core/rng';
import { dayIndex, fmtClock, fmtDuration, isWeekend, MIN_PER_DAY, minuteOfDay } from '../core/time';
import { complaint, type Failing, managerWelcome, NOISE, printerComplaint, STAFF_CHAT, thanks, UPGRADE_LEADS } from '../content/messages';
import { SHOP, START_INVENTORY, type ShopItem } from '../content/shop';
import { workOrder, workOrderKey } from '../content/workOrders';
import { COLLATERAL, DEMO_SCENARIOS, SCENARIOS, scenarioById } from '../incidents/scenarios';
import type { ScenarioDef, ScenarioHost, SolutionStep } from '../incidents/types';
import { isUnsaved, restoreStartup, snapshotConfig } from '../net/config';
import { bootMinutes, NetEngine, type PacketExchange, type UserFlow } from '../net/engine';
import { applyStatic, dhcpClientTick, dhcpRelease, dhcpRenew, enableDhcp } from '../net/hosts';
import { isApipa, isValidIp, isValidMask } from '../net/ip';
import { IosShell } from '../net/cli/ios';
import { LinuxShell } from '../net/cli/linux';
import type { Shell, SimApi } from '../net/cli/shell';
import { WindowsShell } from '../net/cli/windows';
import { type Device, type Flow, type Iface, isIos, makeDevice, makeIface, emptyHost } from '../net/model';
import { snapshotPacketRoutes } from '../render/packets';
import { buildNetwork, connect, nextMac } from '../net/topology';
import { createEmployees, decideMinute, deskOf, type PeopleHost, planDay, rosterOf, updateMovement } from '../world/employees';
import { buildNavGrid, buildWalls, DESKS, EQUIP_POS, type NavGrid, type WallSeg } from '../world/layout';
import { MANAGER_ID, PRINTER_FOR_ZONE, ROSTER, type RosterEntry, SERVICES_BY_DEPT } from '../world/roster';
import type { Email, EmployeeState, GameState, Incident, Task } from './types';

const LEGACY_DESKTOP_SAVE_KEY = 'netops-save-v1';
export const SAVE_VERSION = 4;
export const SPEEDS = [0, 1, 2, 4, 8, 16];
/** sim minutes per real second at 1x */
export const MIN_PER_SEC = 1 / 3;
export const SLA: Record<number, number> = { 1: 30, 2: 60, 3: 120, 4: 240 };
const STEPS_PER_MIN = 50;
const SUB_STEP = 1 / STEPS_PER_MIN;
export const SEV_LABEL: Record<number, string> = { 1: 'P1 Critical', 2: 'P2 High', 3: 'P3 Medium', 4: 'P4 Low' };

export interface Toast {
  id: number;
  kind: 'incident' | 'security' | 'email' | 'manager' | 'good' | 'bad' | 'info';
  title: string;
  body?: string;
  incidentId?: string;
  t: number;
}

export interface RecordedPacket {
  exchange: PacketExchange;
  t: number;
  requestSource: string;
  requestEnd: string;
  replyEnd?: string;
}

export type GameEvent = { type: 'toast'; toast: Toast } | { type: 'flag'; name: string } | { type: 'incident-closed' };

export interface ActionResult {
  ok: boolean;
  msg: string;
}

type SavedGameState = GameState & { frameRemainder?: number };

export function prodLevel(p: number): { label: string; tone: 'good' | 'ok' | 'warn' | 'bad' | 'crit' } {
  if (p >= 90) return { label: 'Excellent', tone: 'good' };
  if (p >= 75) return { label: 'Good', tone: 'ok' };
  if (p >= 60) return { label: 'Degraded', tone: 'warn' };
  if (p >= 40) return { label: 'Poor', tone: 'bad' };
  return { label: 'Critical', tone: 'crit' };
}

/** Career ladder: the score needed for each rank, plus a short name for the XP bar. */
export const RANKS = [
  { min: 0, name: 'Junior Network Technician', short: 'JR TECH' },
  { min: 800, name: 'Network Technician', short: 'TECHNICIAN' },
  { min: 2500, name: 'Network Engineer (CCNA)', short: 'ENGINEER' },
  { min: 5500, name: 'Senior Network Engineer', short: 'SENIOR ENG' },
  { min: 10000, name: 'Principal Network Architect', short: 'ARCHITECT' },
] as const;

export function rankFor(score: number): string {
  return rankProgress(score).name;
}

/** Current rank (level 1–5) and progress towards the next one, 0–100. */
export function rankProgress(score: number): { level: number; name: string; short: string; next: number | null; pct: number } {
  let i = 0;
  while (i + 1 < RANKS.length && score >= RANKS[i + 1].min) i++;
  const r = RANKS[i];
  const next = i + 1 < RANKS.length ? RANKS[i + 1].min : null;
  const pct = next === null ? 100 : Math.max(0, Math.min(100, ((score - r.min) / (next - r.min)) * 100));
  return { level: i + 1, name: r.name, short: r.short, next, pct };
}

export function newState(seed: number, opts: { tutorial: boolean; reproducible: boolean; hintMode: 'earned' | 'free' }): GameState {
  const net = buildNetwork();
  const people = makeRng(seed ^ 0x51ed27);
  return {
    version: SAVE_VERSION,
    seed,
    reproducible: opts.reproducible,
    rng: { incidents: makeRng(seed ^ 0x1234567), people, misc: makeRng(seed ^ 0x7777) },
    t: 6 * 60 + 40,
    speed: 1,
    net,
    employees: createEmployees(people),
    meetings: [],
    incidents: [],
    director: { nextAt: 8 * 60 + 25, lastScenarios: [], cycleSeen: [], nightSecurityDay: -1, counter: 0, collateralCooldown: 0 },
    inbox: [],
    tasks: [],
    budget: 750,
    satisfaction: 70,
    productivity: 100,
    prodSamples: { day: 0, sum: 0, n: 0 },
    prodHistory: [],
    inventory: { ...START_INVENTORY },
    purchases: [],
    manager: [],
    score: 0,
    hintTokens: 3,
    settings: { hintMode: opts.hintMode, autoSlow: true, tutorial: opts.tutorial, cables: 'auto', labels: true, reducedMotion: false },
    tutorial: { step: 0, active: opts.tutorial, done: !opts.tutorial, flags: {} },
    changes: [],
    feed: [],
    gameOver: false,
    days: [],
    seq: 1,
    stats: { resolved: 0, breaches: 0, commands: 0, hintsUsed: 0, securityResolved: 0 },
    lastDailyReport: -1,
    ispRestoreAt: 0,
  };
}

export class Game implements SimApi, ScenarioHost, PeopleHost {
  s: GameState;
  engine: NetEngine;
  packetExchanges: { exchange: PacketExchange; started: number }[] = [];
  packetHistory: RecordedPacket[] = [];
  packetReplay: { exchange: PacketExchange; started: number } | null = null;

  replayPacket(record: RecordedPacket): void {
    this.packetReplay = { exchange: record.exchange, started: performance.now() / 1000 };
    this.touch();
  }

  capturePackets<T>(action: () => T): T {
    const engine = this.engine;
    const previous = engine.onPacket;
    const started = performance.now() / 1000;
    const traces: PacketExchange[] = [];
    engine.onPacket = (exchange) => {
      previous?.(exchange);
      // Keep the last probes in a command, including the actual target after DNS.
      traces.push(exchange);
      if (traces.length > 3) traces.shift();
    };
    try {
      return action();
    } finally {
      engine.onPacket = previous;
      if (traces.length) {
        const name = (id: string | null) => id ? this.s.net.devices[id]?.name ?? id : 'Unknown device';
        for (const exchange of traces) {
          snapshotPacketRoutes(this.s.net, exchange);
          this.packetHistory.push({
            exchange, t: this.now,
            requestSource: name(exchange.request.source), requestEnd: name(exchange.request.end),
            replyEnd: exchange.reply ? name(exchange.reply.end) : undefined,
          });
        }
        this.packetHistory = this.packetHistory.slice(-12);
        const offset = (traces.length - 1) * 0.14;
        this.packetExchanges = [
          ...this.packetExchanges.filter((trace) => started - trace.started < 5),
          ...traces.map((exchange, index) => ({ exchange, started: started + index * 0.14 - offset })),
        ].slice(-4);
      }
    }
  }
  nav: NavGrid;
  walls: WallSeg[];
  private shells = new Map<string, Shell>();
  private listeners = new Set<() => void>();
  private eventListeners = new Set<(e: GameEvent) => void>();
  version = 0;
  private minuteAcc = 0;
  private subStep = 0;
  private toastSeq = 1;
  private lastHealthSlot = -1;
  private laptopPosAt = new Map<string, { x: number; y: number }>();
  private dirtyUi = false;
  private uiTimer = 0;
  skipping = false;
  /** Wall-clock time of the last successful save (not stored in the save itself). */
  lastSavedAt: number | null = null;
  private saveListeners = new Set<(ok: boolean) => void>();

  constructor(state: SavedGameState, readonly demo = false, readonly practice: ScenarioDef | null = null) {
    this.s = state;
    this.engine = new NetEngine(state.net);
    this.engine.onLog = null;
    this.walls = buildWalls();
    this.nav = buildNavGrid(this.walls);
    this.engine.now = Math.floor(state.t);
    this.subStep = Math.min(STEPS_PER_MIN - 1, Math.round((state.t - this.engine.now) * STEPS_PER_MIN));
    if (typeof state.frameRemainder === 'number' && state.frameRemainder >= 0 && state.frameRemainder < SUB_STEP) {
      this.minuteAcc = state.frameRemainder;
    }
    const tutorial = state.tutorial;
    if (tutorial.active && tutorial.flags['tutorial-incident'] && !tutorial.incidentId) {
      tutorial.incidentId = state.incidents.find((inc) => inc.scenario === 'port-shutdown' && inc.data.emp === 'e-akim' && (tutorial.step > 4 || inc.status !== 'resolved'))?.id;
    }
  }

  static create(seed: number, opts: { tutorial: boolean; reproducible: boolean; hintMode: 'earned' | 'free'; demo?: boolean; practice?: ScenarioDef }): Game {
    const g = new Game(newState(seed, opts), opts.demo, opts.practice);
    // initial DHCP leases for every client
    for (const d of Object.values(g.s.net.devices)) if (d.host?.dhcp && d.kind !== 'server') dhcpRenew(g.engine, d.id);
    planDay(g.s, g.s.rng.people);
    const w = managerWelcome(g.s.budget);
    g.managerMsg(w.subject, w.body, 'info');
    g.feed('Day 1 begins. Employees start arriving around 07:00.', 'info');
    if (!opts.tutorial) g.s.director.nextAt = 8 * 60 + 40;
    if (!g.practice) g.addRequestTasks();
    return g;
  }

  // ===========================================================================
  // Subscription

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getVersion = (): number => this.version;

  onEvent(fn: (e: GameEvent) => void): () => void {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  notify(): void {
    this.version++;
    for (const l of this.listeners) l();
  }

  private emit(e: GameEvent): void {
    for (const l of this.eventListeners) l(e);
  }

  touch(): void {
    this.dirtyUi = true;
  }

  // ===========================================================================
  // Basic accessors (ScenarioHost)

  get e(): NetEngine {
    return this.engine;
  }
  get rng(): RngState {
    return this.s.rng.incidents;
  }
  static createPractice(seed: number, scenario: ScenarioDef, demo: boolean): Game | null {
    const game = Game.create(seed, { tutorial: false, reproducible: true, hintMode: 'free', demo, practice: scenario });
    return game.startPractice(scenario) ? game : null;
  }

  get now(): number {
    return this.s.t;
  }
  dev(id: string): Device {
    return this.s.net.devices[id];
  }
  deviceOf(empId: string): Device | null {
    return Object.values(this.s.net.devices).find((d) => d.ownerId === empId) ?? null;
  }
  ownerOf(devId: string): RosterEntry | null {
    const d = this.s.net.devices[devId];
    return d?.ownerId ? (ROSTER.find((r) => r.id === d.ownerId) ?? null) : null;
  }
  employee(empId: string): EmployeeState | undefined {
    return this.s.employees.find((e) => e.id === empId);
  }
  hasUpgrade(id: string): boolean {
    return this.s.purchases.includes(id) || (id === 'lte-backup' && this.s.net.lteBackup);
  }
  invalidate(): void {
    this.engine.invalidate();
  }

  accessPort(devId: string): { sw: Device; port: Iface } | null {
    const d = this.dev(devId);
    if (!d) return null;
    for (const i of d.ifaces) {
      const p = this.engine.peerOf(d.id, i.name);
      if (!p) continue;
      let pd = this.dev(p.dev);
      let pi = pd?.ifaces.find((x) => x.name === p.iface);
      if (pd?.rogue?.bridge) {
        // follow through an unmanaged desk switch
        for (const ri of pd.ifaces) {
          const q = this.engine.peerOf(pd.id, ri.name);
          if (q && q.dev !== d.id) {
            pd = this.dev(q.dev);
            pi = pd.ifaces.find((x) => x.name === q.iface);
            break;
          }
        }
      }
      if (pd && pi && (pd.kind === 'switch' || pd.kind === 'l3switch')) return { sw: pd, port: pi };
    }
    return null;
  }

  hostsInVlan(vlan: number): Device[] {
    return Object.values(this.s.net.devices).filter((d) => {
      if (!['pc', 'laptop', 'printer'].includes(d.kind)) return false;
      if (d.kind === 'laptop') return vlan === 70;
      const ap = this.accessPort(d.id);
      return !!ap && ap.port.mode === 'access' && ap.port.accessVlan === vlan;
    });
  }

  hostOnline(devId: string): boolean {
    const d = this.dev(devId);
    if (!d || !this.engine.isUp(devId)) return false;
    const i = this.engine.primaryIf(d);
    if (!i || !i.ip || isApipa(i.ip) || !this.engine.oper(i).up) return false;
    const gw = d.host?.gateway;
    if (!gw) return false;
    return this.engine.roundTrip(devId, gw, 'icmp', 0, false).ok;
  }

  hostHealthy(devId: string): boolean {
    const r = this.ownerOf(devId);
    if (!r) return this.hostOnline(devId);
    return SERVICES_BY_DEPT[r.dept].every((svc) => {
      const c = this.engine.checkService(devId, svc.host, svc.proto, svc.port);
      return c.ok && c.quality >= 0.6;
    });
  }

  forceRenew(devIds: string[]): void {
    for (const id of devIds) {
      const d = this.dev(id);
      if (!d?.host?.dhcp) continue;
      d.host.leaseExpires = 0;
      d.host.lastDhcpAttempt = -999;
      dhcpRenew(this.engine, id);
    }
  }

  addRogue(spec: Parameters<ScenarioHost['addRogue']>[0]): Device {
    const net = this.s.net;
    const d = makeDevice(spec.id, spec.name, 'rogue', spec.model, 'corridor', spec.pos);
    d.serial = 'unknown';
    d.addedAt = this.now;
    d.ifaces.push(makeIface(spec.id, 'eth0', nextMac(net, spec.vendor), {}));
    if (spec.ip) {
      d.ifaces[0].ip = spec.ip;
      d.ifaces[0].mask = spec.mask;
      d.host = emptyHost();
      d.host.dhcp = false;
      d.host.ip = spec.ip;
      d.host.mask = spec.mask;
      d.host.gateway = spec.gw ?? null;
    }
    const extra: string[] = [];
    for (let k = 0; k < (spec.extraMacs ?? 0); k++) extra.push(nextMac(net, 'lenovo'));
    d.rogue = { vendor: spec.vendor, description: '', dhcp: spec.dhcp ?? null, discoveredBy: null, extraMacs: extra, sendsBpdu: !!spec.sendsBpdu, bridge: false, restoreLink: null };
    net.devices[d.id] = d;
    // free the switch port if something is plugged in
    for (const [lid, l] of Object.entries(net.links)) {
      if ((l.a.dev === spec.swId && l.a.iface === spec.port) || (l.b.dev === spec.swId && l.b.iface === spec.port)) delete net.links[lid];
    }
    connect(net, [d.id, 'eth0'], [spec.swId, spec.port], 'copper', 'rogue');
    this.invalidate();
    return d;
  }

  removeDevice(id: string): void {
    const net = this.s.net;
    const d = net.devices[id];
    if (!d) return;
    for (const [lid, l] of Object.entries(net.links)) if (l.a.dev === id || l.b.dev === id) delete net.links[lid];
    const rl = d.rogue?.restoreLink;
    delete net.devices[id];
    if (rl) connect(net, rl.a, rl.b, 'copper', 'access');
    this.shells.delete(id);
    this.invalidate();
  }

  addFlow(f: Flow): void {
    this.s.net.flows.push(f);
  }

  removeFlows(pred: (f: Flow) => boolean): void {
    this.s.net.flows = this.s.net.flows.filter((f) => !pred(f));
  }

  serverLog(devId: string, msg: string): void {
    this.engine.log(devId, msg);
  }

  feed(msg: string, kind: 'info' | 'good' | 'bad' | 'security' | 'change' = 'info'): void {
    this.s.feed.push({ t: this.now, msg, kind });
    if (this.s.feed.length > 200) this.s.feed.splice(0, this.s.feed.length - 200);
    this.touch();
  }

  managerMsg(subject: string, body: string, kind: 'info' | 'praise' | 'warning' | 'budget' | 'escalation' | 'review' = 'info'): void {
    this.s.manager.push({ id: `mm${this.s.seq++}`, t: this.now, subject, body, kind, read: false });
    this.toast({ kind: 'manager', title: `Dana: ${subject}` });
  }

  toast(t: Omit<Toast, 'id' | 't'>): void {
    this.emit({ type: 'toast', toast: { ...t, id: this.toastSeq++, t: this.now } });
    this.touch();
  }

  flag(name: string): void {
    if (this.s.tutorial.flags[name]) return;
    this.s.tutorial.flags[name] = true;
    this.emit({ type: 'flag', name });
    this.touch();
  }

  // ===========================================================================
  // SimApi (for shells)

  recordChange(devId: string, what: string): void {
    this.s.changes.push({ t: this.now, dev: devId, what });
    if (this.s.changes.length > 80) this.s.changes.shift();
    if (!/^(write memory|clear )/.test(what)) this.feed(`Change on ${this.dev(devId)?.name ?? devId}: ${what}`, 'change');
    this.invalidate();
    this.touch();
  }

  onCommand(devId: string, canon: string, _raw: string): void {
    this.s.stats.commands++;
    this.flag('cli-used');
    const c = canon.toLowerCase();
    const tutorial = this.tutorialIncident;
    if (devId === tutorial?.data.dev && c.startsWith('ipconfig')) this.flag('cmd-ipconfig');
    if (c.startsWith('ping')) this.flag('cmd-ping');
    if (devId === tutorial?.data.sw && (c.startsWith('show ip interface brief') || c.startsWith('show interfaces status'))) this.flag('cmd-show-int');
    if (c.startsWith('enable')) this.flag('cmd-enable');
    if (c.startsWith('configure terminal')) this.flag('cmd-conf');
    this.markViewed(devId);
    this.touch();
  }

  reloadDevice(devId: string): void {
    const d = this.dev(devId);
    if (!d) return;
    if (d.ios) {
      restoreStartup(d);
      this.engine.log(devId, '%SYS-5-RESTART: System restarted --');
    }
    d.bootUntil = this.now + bootMinutes(d.kind);
    if (d.host?.dhcp) {
      d.host.leaseExpires = 0;
      d.host.lastDhcpAttempt = -999;
      d.ifaces[0].ip = null;
      d.host.ip = null;
    }
    this.shells.delete(devId);
    this.invalidate();
    this.touch();
  }

  dhcpRenew(devId: string) {
    return dhcpRenew(this.engine, devId);
  }
  dhcpRelease(devId: string): void {
    dhcpRelease(this.engine, devId);
  }
  applyStatic(devId: string, cfg: { ip: string; mask: string; gateway: string; dns: string[] }): void {
    applyStatic(this.engine, devId, cfg);
  }
  enableDhcp(devId: string): void {
    enableDhcp(this.engine, devId);
  }

  restartService(devId: string, svcName: string, action: 'start' | 'stop' | 'restart'): ActionResult {
    const d = this.dev(devId);
    const s = d?.server?.services.find((x) => x.name === svcName || x.id === svcName);
    if (!d || !s) return { ok: false, msg: 'Unknown service' };
    if (action === 'stop') {
      s.running = false;
      s.failed = null;
      this.serverLog(devId, `systemd[1]: Stopped ${s.label}.`);
    } else {
      if (d.server!.diskUsedPct >= 99) {
        s.running = false;
        s.failed = 'disk';
        this.serverLog(devId, `${s.name}[${4000 + int(this.s.rng.misc, 0, 999)}]: FATAL: could not write pid file: No space left on device`);
        this.serverLog(devId, `systemd[1]: ${s.name}.service: Failed with result 'exit-code'.`);
        this.invalidate();
        return { ok: false, msg: 'Service failed to start (no space left on device)' };
      }
      s.running = true;
      s.failed = null;
      this.serverLog(devId, `systemd[1]: ${action === 'restart' ? 'Restarted' : 'Started'} ${s.label}.`);
    }
    this.recordChange(devId, `systemctl ${action} ${s.name}`);
    return { ok: true, msg: '' };
  }

  freeDisk(devId: string): number {
    const srv = this.dev(devId)?.server;
    if (!srv || srv.diskUsedPct <= 60) return 0;
    const before = srv.diskUsedPct;
    srv.diskUsedPct = 52 + int(this.s.rng.misc, 0, 8);
    this.recordChange(devId, 'journalctl --vacuum-size');
    return ((before - srv.diskUsedPct) / 100) * 98;
  }

  getShell(devId: string): Shell | null {
    let sh = this.shells.get(devId);
    if (sh) return sh;
    const d = this.dev(devId);
    if (!d) return null;
    if (isIos(d)) sh = new IosShell(devId, this);
    else if (d.kind === 'pc' || d.kind === 'laptop') sh = new WindowsShell(devId, this);
    else if (d.kind === 'server') sh = new LinuxShell(devId, this);
    else return null;
    this.shells.set(devId, sh);
    return sh;
  }

  markViewed(devId: string): void {
    for (const inc of this.s.incidents) {
      if (inc.status === 'resolved') continue;
      const v = ((inc.data._viewed as string[]) ??= []);
      if (!v.includes(devId)) v.push(devId);
    }
  }

  // ===========================================================================
  // PeopleHost

  tryPrint(e: EmployeeState): boolean {
    const r = rosterOf(e.id);
    const prnId = PRINTER_FOR_ZONE[r.zone];
    const dev = this.deviceOf(e.id);
    if (!prnId || !dev) return true;
    const prn = this.dev(prnId);
    const ok = (() => {
      if (!prn || !this.engine.isUp(prnId) || prn.printer?.status !== 'ready') return false;
      const ip = prn.ifaces[0].ip;
      if (!ip) return false;
      const rt = this.engine.roundTrip(dev.id, ip, 'tcp', 9100, true);
      return rt.ok && rt.fwd.dstDev === prnId;
    })();
    if (ok) {
      prn.printer!.pagesToday += int(this.s.rng.people, 1, 12);
    } else {
      e.frustration = Math.min(100, e.frustration + 12);
      if (this.now - e.lastEmailAt > 60 && chance(this.s.rng.people, 0.6)) {
        const m = printerComplaint(this.s.rng.people, r, prn?.name ?? 'the printer');
        e.lastEmailAt = this.now;
        const inc = this.s.incidents.find((i) => i.status !== 'resolved' && (i.affectedDevs.includes(prnId) || i.affectedDevs.includes(dev.id)));
        this.addEmail({ from: e.id, fromName: r.name, subject: m.subject, body: m.body, kind: 'report', incidentId: inc?.id ?? null });
      }
    }
    return ok;
  }

  onNocVisit(e: EmployeeState): void {
    const r = rosterOf(e.id);
    this.feed(`${r.name} walked over to the NOC: "${e.failing.length ? `${e.failing[0]} isn't working` : 'the network is acting up'} — any news?"`, 'bad');
    this.s.satisfaction = Math.max(0, this.s.satisfaction - 0.5);
  }

  onReboot(e: EmployeeState): void {
    const d = this.deviceOf(e.id);
    if (d) {
      this.reloadDevice(d.id);
      this.feed(`${rosterOf(e.id).name} restarted their computer hoping it fixes the network.`, 'info');
    }
  }

  onArrived(_e: EmployeeState): void {}

  // ===========================================================================
  // Main loop

  /** Advance the simulation by real seconds (called every animation frame). */
  frame(dtReal: number): void {
    if (this.s.gameOver && this.s.speed > 0) this.s.speed = 0;
    const dtMin = Math.min(0.25, dtReal) * SPEEDS[this.s.speed] * MIN_PER_SEC;
    // fixed sub-steps tied to simulation time: the simulation is identical
    // whatever the frame rate, which keeps seeded runs reproducible
    this.minuteAcc += dtMin;
    let guard = 0;
    while (this.minuteAcc + 1e-9 >= SUB_STEP && guard++ < 2000) {
      this.minuteAcc -= SUB_STEP;
      updateMovement(this, SUB_STEP);
      this.subStep++;
      if (this.subStep >= STEPS_PER_MIN) {
        this.subStep = 0;
        this.s.t = Math.floor(this.s.t) + 1;
        this.minuteTick();
      } else this.s.t = Math.floor(this.s.t) + this.subStep * SUB_STEP;
    }
    this.uiTimer += dtReal;
    if (this.dirtyUi || this.uiTimer > 0.25) {
      this.dirtyUi = false;
      this.uiTimer = 0;
      this.notify();
    }
  }

  setSpeed(i: number): void {
    this.s.speed = this.s.gameOver || !Number.isFinite(i) ? 0 : Math.max(0, Math.min(SPEEDS.length - 1, Math.trunc(i)));
    if (this.s.speed > 0) this.flag('speed-changed');
    this.touch();
  }

  continueInSandbox(): void {
    this.s.sandboxMode = true;
    this.s.gameOver = false;
    this.setSpeed(1);
  }

  minuteTick(): void {
    const s = this.s;
    const e = this.engine;
    e.now = s.t;
    const mod = minuteOfDay(s.t);
    const day = dayIndex(s.t);
    // new day planning
    if (mod >= 360 && mod < 361) {
      planDay(s, s.rng.people);
      if (!isWeekend(s.t)) this.feed(`Day ${day + 1} — ${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][day % 7]}. ${s.meetings.length} meetings scheduled.`, 'info');
      if (!this.practice) this.addRequestTasks();
    }
    // Give older saves their first shift checks when resumed during the workday.
    if (!this.practice && mod < 1110) this.addWorkOrders(day);
    // night power blip (no UPS): reboots a switch and discards unsaved config
    if (!this.practice && mod >= 133 && mod < 134 && day >= 1 && !this.hasUpgrade('ups') && chance(s.rng.misc, 0.25)) this.powerBlip();
    // devices finishing boot need a recompute
    for (const d of Object.values(s.net.devices)) {
      if (d.bootUntil > 0 && d.bootUntil <= s.t && d.bootUntil > s.t - 1.01) this.invalidate();
      if (d.pc && d.pc.reimageUntil > 0 && s.t >= d.pc.reimageUntil) {
        d.pc.reimageUntil = 0;
        d.pc.compromised = false;
        d.pc.malware = null;
        this.feed(`${d.name} finished re-imaging — clean build restored.`, 'good');
        if (d.host) {
          d.host.dhcp = true;
          d.host.dnsFromDhcp = true;
        }
      }
      if (d.pc && d.pc.scanUntil > 0 && s.t >= d.pc.scanUntil) {
        d.pc.scanUntil = 0;
        if (d.pc.compromised) {
          this.feed(`EDR scan on ${d.name}: removed ${d.pc.malware?.proc} (trojan) and its persistence.`, 'good');
          d.pc.compromised = false;
          d.pc.malware = null;
        } else this.feed(`EDR scan on ${d.name}: no threats found.`, 'info');
      }
    }
    // ISP restoration
    if (s.net.ispOutage && s.ispRestoreAt && s.t >= s.ispRestoreAt) {
      s.net.ispOutage = false;
      this.invalidate();
      this.feed('ISP: circuit restored (RFO: fiber cut in the metro network).', 'good');
    }
    // laptops follow their owners into meetings
    this.syncLaptops();
    // people
    decideMinute(this);
    // DHCP clients
    for (const d of Object.values(s.net.devices)) if (d.host?.dhcp) dhcpClientTick(e, d);
    // traffic & counters
    if (s.protectedBackupUntil !== undefined && s.t >= s.protectedBackupUntil) {
      this.removeFlows((flow) => flow.id === 'shift-backup');
      s.protectedBackupUntil = undefined;
    }
    e.minuteTick(this.userFlows());
    if (!this.practice && !this.demo && mod % 5 === 0) this.observeUpgradeResults();
    // health (staggered every 2 minutes)
    this.evalHealth();
    // productivity
    this.updateProductivity();
    // incidents
    this.directorTick();
    this.incidentTick();
    if (!this.practice && !this.demo) this.sendLinkedReports();
    this.tasksTick();
    // guest Wi-Fi churn keeps DHCP pools realistic
    if (!isWeekend(s.t) && mod > 480 && mod < 1080 && chance(s.rng.misc, 0.04)) this.guestLease();
    // noise mail
    if (!isWeekend(s.t) && mod > 470 && mod < 1060 && chance(s.rng.misc, 0.006)) {
      const n = pick(s.rng.misc, NOISE);
      this.addEmail({ from: 'system', fromName: n.from, subject: n.subject, body: n.body, kind: 'noise', incidentId: null });
    }
    if (mod % 10 === 0) this.staffInboxTick(day, mod);
    // daily report
    if (!this.practice && mod >= 1110 && s.lastDailyReport !== day && !isWeekend(s.t)) this.dailyReport();
    this.touch();
  }

  private syncLaptops(): void {
    for (const d of Object.values(this.s.net.devices)) {
      if (d.kind !== 'laptop' || !d.ownerId) continue;
      const emp = this.employee(d.ownerId);
      const desk = DESKS.find((x) => x.id === rosterOf(d.ownerId!).desk)!;
      const carry = emp && emp.present && (emp.state === 'meeting' || (emp.state === 'walking' && emp.plan?.kind === 'meeting'));
      const target = carry ? emp!.pos : desk.pcPos;
      d.pos = { x: target.x, y: target.y };
      const last = this.laptopPosAt.get(d.id);
      if (!last || Math.hypot(last.x - d.pos.x, last.y - d.pos.y) > 40) {
        this.laptopPosAt.set(d.id, { ...d.pos });
        this.invalidate();
      }
    }
  }

  private userFlows() {
    const flows: UserFlow[] = [];
    for (const emp of this.s.employees) {
      if (!emp.present || emp.state !== 'working') continue;
      const d = this.deviceOf(emp.id);
      if (!d) continue;
      const r = rosterOf(emp.id);
      const svc = SERVICES_BY_DEPT[r.dept][int(this.s.rng.misc, 0, SERVICES_BY_DEPT[r.dept].length - 1)];
      const dst = this.engine.resolve(d.id, svc.host);
      if (!dst.ok || !dst.ip) continue;
      flows.push({ src: d.id, dstIp: dst.ip, proto: svc.proto, port: svc.port, mbps: range(this.s.rng.misc, 0.5, r.dept === 'Design' ? 9 : 5) });
    }
    return flows;
  }

  private evalHealth(): void {
    const slot = Math.floor(this.s.t);
    if (slot === this.lastHealthSlot) return;
    this.lastHealthSlot = slot;
    const s = this.s;
    s.employees.forEach((emp, idx) => {
      if (!emp.present) {
        emp.blockedSince = null;
        return;
      }
      if ((idx + slot) % 2 !== 0) return;
      const d = this.deviceOf(emp.id);
      if (!d) return;
      // a user waiting for their own PC to restart/re-image isn't evaluated
      if (d.powered && !this.engine.isUp(d.id)) {
        emp.health = 0;
        return;
      }
      const r = rosterOf(emp.id);
      const svcs = SERVICES_BY_DEPT[r.dept];
      let sum = 0;
      let tot = 0;
      const failing: Failing[] = [];
      for (const svc of svcs) {
        const c = this.engine.checkService(d.id, svc.host, svc.proto, svc.port);
        tot += svc.weight;
        const q = c.ok ? Math.min(1, c.quality / 0.85) : 0;
        sum += svc.weight * q;
        if (!c.ok || c.quality < 0.6) failing.push({ label: svc.label.replace(/ \(.*\)$/, ''), stage: c.ok ? 'quality' : c.stage, detail: c.detail, internal: svc.host.endsWith('.corp.local') });
      }
      emp.health = tot ? sum / tot : 1;
      emp.failing = failing.map((f) => f.label);
      emp.healthDetail = failing.map((f) => `${f.label}: ${f.stage}`).join('; ');
      const working = emp.state === 'working';
      const blocked = emp.health < 0.75;
      if (working && blocked) {
        if (emp.blockedSince === null) emp.blockedSince = s.t;
        emp.frustration = Math.min(100, emp.frustration + (1 - emp.health) * 6);
        if (!emp.bubble || emp.bubble.icon === 'ok') emp.bubble = { icon: emp.health < 0.35 ? 'no-net' : 'slow', until: s.t + 2.5 };
        // complain by email after their personal patience runs out
        const sig = failing
          .map((f) => f.label + f.stage)
          .sort()
          .join('|');
        const blockedFor = s.t - emp.blockedSince;
        if (failing.length && blockedFor >= emp.patience && emp.emailedFor !== sig && s.t - emp.lastEmailAt > 45) {
          const inc = this.incidentFor(d.id);
          const count = inc ? s.inbox.filter((m) => m.incidentId === inc.id && m.kind === 'report').length : 0;
          if (!inc || count < 3) {
            const m = complaint(s.rng.people, r, failing, failing.length === svcs.length);
            emp.emailedFor = sig;
            emp.lastEmailAt = s.t;
            this.addEmail({ from: emp.id, fromName: r.name, subject: m.subject, body: m.body, kind: 'report', incidentId: inc?.id ?? null });
          }
        }
      } else if (!blocked) {
        if (emp.blockedSince !== null && emp.emailedFor && s.t - emp.blockedSince > emp.patience && chance(s.rng.people, 0.35)) {
          const m = thanks(s.rng.people, r);
          this.addEmail({ from: emp.id, fromName: r.name, subject: m.subject, body: m.body, kind: 'thanks', incidentId: null });
        }
        emp.blockedSince = null;
        emp.emailedFor = null;
        emp.frustration = Math.max(0, emp.frustration - 1.5);
      }
    });
    this.detectCollateral();
  }

  private updateProductivity(): void {
    const s = this.s;
    let output = 0;
    let workers = 0;
    for (const emp of s.employees) {
      if (!emp.present) continue;
      let rate: number | null = null;
      if (emp.state === 'working') rate = emp.health * (1 - emp.frustration / 300);
      else if (emp.state === 'meeting') rate = emp.health * 0.92;
      else if (emp.state === 'visiting' || (emp.state === 'walking' && emp.plan?.kind === 'visiting')) rate = 0;
      if (rate === null) continue;
      emp.workRate = rate;
      output += rate;
      workers++;
    }
    if (!isWeekend(s.t) && minuteOfDay(s.t) >= 8 * 60 && minuteOfDay(s.t) < 18 * 60 + 30 && workers >= 3) {
      const workRate = output / workers;
      const overdueIncidents = s.incidents.filter((inc) =>
        inc.status === 'open' && inc.fixedSince === null && (inc.slaElapsed ?? 0) >= SLA[inc.severity] * 0.65,
      ).length;
      const dueTasks = s.tasks.filter((task) =>
        !task.done && !task.failed && task.due !== null && task.due - s.t <= 45,
      ).length;
      const backlog = Math.min(0.75, overdueIncidents * 0.25 + dueTasks * 0.12);
      const target = Math.max(0, workRate * 100 - backlog * 12);
      const response = target < s.productivity ? 0.32 : 0.23;
      s.productivity += (target - s.productivity) * response;

      if (!s.tutorial.active && Math.floor(s.t) % 15 === 0) {
        const pressure = Math.min(1, Math.max(0, 0.92 - workRate) + backlog);
        if (pressure > 0.06) {
          s.satisfaction = Math.max(0, s.satisfaction - Math.min(1.25, pressure * 1.6));
          s.score = Math.max(0, s.score - Math.ceil(pressure * 6));
        }
      }

      const day = dayIndex(s.t);
      if (s.prodSamples.day !== day) s.prodSamples = { day, sum: 0, n: 0 };
      s.prodSamples.sum += s.productivity;
      s.prodSamples.n++;
    }
    if (Math.floor(s.t) % 10 === 0) {
      s.prodHistory.push(Math.round(s.productivity));
      if (s.prodHistory.length > 144) s.prodHistory.shift();
    }
  }

  private staffInboxTick(day: number, minute: number): void {
    if (isWeekend(this.now)) return;
    const s = this.s;
    const rng = makeRng(s.seed ^ hash(`staff-inbox:${day}:${minute}`));
    const staff = s.employees.filter((emp) => emp.present && emp.id !== MANAGER_ID);
    if (!staff.length) return;
    const send = (sender: EmployeeState, message: { subject: string; body: string }, upgradeId?: string, incidentId: string | null = null) => {
      const who = rosterOf(sender.id);
      this.addEmail({
        ...message, body: `${message.body}\n\n${who.name.split(' ')[0]}`,
        from: who.id, fromName: who.name, kind: upgradeId ? 'upgrade' : 'chat', incidentId, upgradeId,
      });
    };

    const chatGroup = minute === 8 * 60 + 20 ? (day % 2 === 0 ? 'greeting' : 'life')
      : minute === 12 * 60 + 40 ? (day % 2 === 0 ? 'complaint' : 'life')
      : null;
    if (chatGroup) {
      const recent = (s.inbox.filter((mail) => mail.kind === 'chat')).slice(-10);
      const choices = STAFF_CHAT[chatGroup];
      const fresh = choices.filter((choice) => !recent.some((mail) => mail.subject === choice.subject));
      const message = pick(rng, fresh.length ? fresh : choices);
      const senders = staff.filter((emp) => !recent.slice(-3).some((mail) => mail.from === emp.id));
      send(pick(rng, senders.length ? senders : staff), message);
      return;
    }

    if (minute < 9 * 60 || minute > 16 * 60 || minute % 30 !== 0) return;
    if (s.inbox.some((mail) => mail.kind === 'upgrade' && dayIndex(mail.t) === day)) return;
    for (const incident of s.incidents.slice().reverse()) {
      if (incident.status === 'latent' || incident.reportedAt === null || this.now - incident.reportedAt > MIN_PER_DAY) continue;
      const lead = UPGRADE_LEADS[incident.scenario];
      if (!lead || this.hasUpgrade(lead.upgradeId)) continue;
      if (lead.upgradeId === 'lte-backup' && s.net.lteBackup) continue;
      if (lead.upgradeId === 'desk-spares' && (s.inventory.cable ?? 0) >= 5) continue;
      if (s.inbox.some((mail) => mail.upgradeId === lead.upgradeId && this.now - mail.t < 3 * MIN_PER_DAY)) continue;
      const affected = staff.filter((emp) => {
        const device = this.deviceOf(emp.id);
        return device && incident.affectedDevs.includes(device.id);
      });
      send(pick(rng, affected.length ? affected : staff), lead, lead.upgradeId, incident.id);
      return;
    }
  }

  private guestLease(): void {
    const core = this.dev('core-sw1');
    const pool = core.ios?.dhcpPools.find((p) => p.name === 'WIFI');
    if (!pool) return;
    const mac = nextMac(this.s.net, 'tplink').replace(/^50:c7:bf/, 'da:a1:19');
    this.engine.allocate(core, pool, mac, null, undefined);
  }

  // ===========================================================================
  // Incidents

  incidentFor(devId: string): Incident | undefined {
    return this.s.incidents.find((i) => i.status !== 'resolved' && i.affectedDevs.includes(devId));
  }

  activeIncidents(): Incident[] {
    return this.s.incidents.filter((i) => i.status !== 'resolved');
  }

  openIncidents(): Incident[] {
    return this.s.incidents.filter((i) => i.status === 'open');
  }

  get tutorialIncident(): Incident | undefined {
    const id = this.s.tutorial.incidentId;
    return id ? this.s.incidents.find((inc) => inc.id === id) : undefined;
  }

  replayTutorial(): void {
    const incident = this.tutorialIncident;
    const incidentId = incident?.status === 'resolved' ? undefined : incident?.id;
    this.s.tutorial = { step: 0, active: true, done: false, flags: {}, incidentId };
    this.touch();
  }

  spawnScenario(def: ScenarioDef, opts?: { target?: string; delay?: number }): Incident | null {
    if (this.demo && !DEMO_SCENARIOS.some(({ id }) => id === def.id)) return null;
    const inj = def.inject(this, opts);
    if (!inj) return null;
    this.invalidate();
    const s = this.s;
    const detectDelay = opts?.delay ?? (def.detect === 'users' ? range(s.rng.incidents, 3, 9) : def.detect === 'ids' ? range(s.rng.incidents, 1, 3) : this.hasUpgrade('nms') ? 1 : range(s.rng.incidents, 2, 5));
    const inc: Incident = {
      id: `INC-${String(1000 + s.director.counter++).padStart(4, '0')}`,
      scenario: def.id,
      title: '',
      symptom: '',
      area: '',
      severity: def.severity,
      security: !!def.security,
      createdAt: s.t,
      reportedAt: s.t + detectDelay,
      slaElapsed: 0,
      status: 'latent',
      resolvedAt: null,
      data: inj.data,
      affectedDevs: inj.affected,
      hintsUsed: 0,
      verifyAttempts: 0,
      escalations: 0,
      breached: false,
      statusUpdates: 0,
      checklist: [],
      fixedSince: null,
      score: 0,
      rootCause: '',
      fixSummary: '',
      verified: false,
      timeline: [{ t: s.t, msg: 'Fault began' }],
    };
    // informational variants (fully mitigated by upgrades) are low severity
    if (inj.affected.length === 0 && def.id !== 'rogue-scanner' && !def.security) inc.severity = Math.max(inc.severity, 3) as Incident['severity'];
    if (def.id === 'dos-flood' && this.hasUpgrade('ddos')) inc.severity = 3;
    s.incidents.push(inc);
    // Recent incidents help the director space out future repeats.
    s.director.lastScenarios = [...s.director.lastScenarios, def.id].slice(this.demo ? -2 : -5);
    return inc;
  }

  startPractice(def: ScenarioDef): boolean {
    const incident = this.spawnScenario(def, { delay: 0 });
    if (!incident) return false;
    this.openIncident(incident);
    return true;
  }

  private openIncident(inc: Incident): void {
    const def = scenarioById(inc.scenario)!;
    const a = def.alert(this, inc);
    inc.title = a.title;
    inc.symptom = a.symptom;
    inc.area = a.area;
    inc.status = 'open';
    inc.reportedAt = this.s.t;
    inc.checklist = (def.checklist?.(this, inc) ?? [
      { id: 'diagnose', text: 'Diagnose the root cause' },
      { id: 'fix', text: 'Apply a fix' },
      { id: 'verify', text: 'Verify service is restored, then close the incident' },
    ]).map((c) => ({ ...c, done: false }));
    inc.timeline.push({ t: this.s.t, msg: `Reported: ${a.title}` });
    this.toast({ kind: inc.security ? 'security' : 'incident', title: `${inc.security ? '⚠ SECURITY · ' : ''}${SEV_LABEL[inc.severity]} — ${a.title}`, body: a.area, incidentId: inc.id });
    this.feed(`${inc.id} opened (${SEV_LABEL[inc.severity]}): ${a.title}`, inc.security ? 'security' : 'bad');
    if (def.detect === 'ids') this.addEmail({ from: 'system', fromName: 'IDS · FW-EDGE', subject: `[ALERT] ${a.title}`, body: `${a.symptom}\n\nSeverity: ${SEV_LABEL[inc.severity]}\nSensor: FW-EDGE (inline)\nIncident: ${inc.id}`, kind: 'security', incidentId: inc.id });
    if (def.detect === 'monitoring') this.addEmail({ from: 'system', fromName: 'NMS Monitoring', subject: `[DOWN] ${a.title}`, body: `${a.symptom}\n\nIncident: ${inc.id}`, kind: 'system', incidentId: inc.id });
    if (this.s.settings.autoSlow && this.s.speed > 1) this.s.speed = 1;
    if (inc.severity === 1) this.managerMsg(`${inc.id}: ${a.title}`, `I'm hearing about "${a.title.toLowerCase()}". This is hurting the whole company — please prioritise it and keep me posted.\n\n— Dana`, 'escalation');
    this.flag('incident-open');
  }

  private directorTick(): void {
    const s = this.s;
    const now = s.t;
    const mod = minuteOfDay(now);
    const day = dayIndex(now);
    // tutorial incident
    if (s.tutorial.active && !s.tutorial.done) {
      if (s.tutorial.flags['tutorial-incident'] && !s.tutorial.incidentId) {
        const def = scenarioById('port-shutdown')!;
        const incident = s.incidents.find((inc) => inc.scenario === def.id && inc.status !== 'resolved')
          ?? this.spawnScenario(def, { target: 'e-akim', delay: 0 })
          ?? this.spawnScenario(def, { delay: 0 });
        if (incident) s.tutorial.incidentId = incident.id;
      }
      return;
    }
    if (this.practice || isWeekend(now)) return;
    const active = this.activeIncidents();
    // night-time security event (at most one per night, from day 2)
    if (!this.demo && day >= 1 && s.director.nightSecurityDay !== day && (mod > 1170 || mod < 330) && active.length === 0) {
      s.director.nightSecurityDay = day;
      if (chance(s.rng.incidents, 0.3)) {
        const cands = SCENARIOS.filter((x) => x.security && !x.workHoursOnly && x.minDay <= day);
        this.spawnScheduledScenario(cands, false);
      }
    }
    if (now < s.director.nextAt) return;
    if (mod < 470 || mod > 1005) return;
    const cap = day === 0 ? 1 : day < 3 ? 2 : 3;
    if (active.length >= cap) {
      s.director.nextAt = now + 20;
      return;
    }
    const recent = s.incidents.filter((i) => now - i.createdAt < 30).length;
    if (recent) {
      s.director.nextAt = now + 15;
      return;
    }
    if (!this.demo && day % 7 === 2 && mod >= 630 && mod <= 720 && s.director.linkedShiftDay !== day &&
      active.length === 0 && this.startLinkedShift(day)) {
      s.director.nextAt = now + 90;
      return;
    }
    const hasP1 = active.some((i) => i.severity === 1);
    const hasSec = active.some((i) => i.security);
    const cands = (this.demo ? DEMO_SCENARIOS : SCENARIOS).filter(
      (x) => x.minDay <= day && !active.some((i) => i.scenario === x.id) && !(hasP1 && x.severity === 1) && !(hasSec && x.security) && !(day === 0 && x.severity === 1),
    );
    const spawned = this.spawnScheduledScenario(cands);
    const difficulty = day === 0 ? 1.35 : day === 1 ? 1.1 : day === 2 ? 0.95 : 0.85;
    s.director.nextAt = now + range(s.rng.incidents, 65, 130) * difficulty + (spawned?.security ? 25 : 0);
  }


  private startLinkedShift(day: number): boolean {
    const s = this.s;
    if (s.net.flows.some((flow) => flow.kind === 'backup')) return false;
    if (s.net.backupRateLimit) {
      s.protectedBackupUntil = this.now + 25;
      this.addFlow({
        id: 'shift-backup', src: 'srv-backup', dstIp: '34.117.59.81', proto: 'tcp', port: 443,
        mbps: s.net.ispMbps * 0.97, label: 'Scheduled full snapshot', kind: 'backup',
      });
    } else {
      const incident = this.spawnScenario(scenarioById('backup-congestion')!, { delay: 0 });
      if (!incident) return false;
      incident.data.linkedShift = true;
    }
    s.director.linkedShiftDay = day;
    return true;
  }

  private sendLinkedReports(): void {
    const incident = this.openIncidents().find((inc) => inc.data.linkedShift === true && inc.fixedSince === null);
    if (!incident || incident.reportedAt === null) return;
    const reports = [
      { from: 'd-ksato', subject: 'Client calls keep freezing', body: 'Our remote design review keeps cutting out. The design files on the office share still open.' },
      { from: 'e-mchen', subject: 'Uploads barely move', body: 'A build upload to our cloud service is crawling. Internal Git responds as usual.' },
      { from: 'f-epetrova', subject: 'Cloud portal too slow to submit', body: 'The supplier portal keeps timing out during approval. The internal finance application still works.' },
    ];
    const index = Number(incident.data.linkedReports ?? 0);
    const report = reports[index];
    if (!report || this.now - incident.reportedAt < 2 + index * 8) return;
    this.addEmail({ ...report, fromName: rosterOf(report.from).name, kind: 'report', incidentId: incident.id });
    incident.data.linkedReports = index + 1;
  }

  private observeUpgradeResults(): void {
    const s = this.s;
    const day = dayIndex(s.t);
    if (s.lastDailyReport === day) return;
    const results = s.shiftUpgradeResults ??= [];
    const record = (id: string, detail: string) => {
      if (results.some((result) => result.id === id && dayIndex(result.t) === day)) return;
      results.push({ id, detail, t: s.t });
    };
    const limit = s.net.backupRateLimit;
    const backup = s.net.flows.find((flow) => flow.kind === 'backup' && flow.blockedAt === null);
    if (limit && backup && this.engine.isUp(backup.src) && backup.mbps > s.net.ispMbps * limit && this.engine.wanUtil() < 0.85) {
      record('backup-limit', 'Capped a full backup at ' + Math.round(s.net.ispMbps * limit) + ' Mb/s. WAN usage stayed below 85% at the time of the check.');
    }
    const uplink = s.incidents.find((inc) => inc.status === 'open' && inc.scenario === 'uplink-failure');
    if (uplink?.data.redundant && !uplink.data.upgradeObserved && uplink.fixedSince === null &&
      this.engine.iface('sw-eng', 'GigabitEthernet1/1/1')?.hwFault === 'dead' &&
      this.engine.checkService('pc-eng-02', 'git.corp.local', 'tcp', 443).ok) {
      uplink.data.upgradeObserved = true;
      record('redundant-uplinks', 'Engineering reached internal Git while the primary uplink was down.');
    }
    if (s.net.ispOutage && s.net.lteBackup && !results.some((result) => result.id === 'lte-backup' || result.id === 'lte-150') &&
      this.engine.roundTrip('noc-pc', '8.8.8.8', 'icmp', 0, false).ok) {
      record(this.hasUpgrade('lte-150') ? 'lte-150' : 'lte-backup', 'A public connectivity check passed over the standby WAN during the primary ISP outage.');
    }
  }

  private spawnScheduledScenario(candidates: ScenarioDef[], restartCycleOnRepeat = true): Incident | null {
    const { director, rng } = this.s;
    const seen = new Set(director.cycleSeen ?? director.lastScenarios);
    const recentCats = new Set(director.lastScenarios.map((id) => scenarioById(id)?.category));
    const available = candidates.filter((scenario) => scenario.weight > 0);
    // Keep a cooldown without ruling out the entire pool on quieter shifts.
    const cooldown = Math.max(1, available.length - 2);
    const recent = new Set(director.lastScenarios.slice(-cooldown));
    const eligible = available.filter((scenario) => !recent.has(scenario.id));
    const unseen = eligible.filter((scenario) => !seen.has(scenario.id));
    const repeats = eligible.filter((scenario) => seen.has(scenario.id));
    for (let tries = 0; tries < 8; tries++) {
      const pool = unseen.length ? unseen : repeats;
      const def = weighted(rng.incidents, pool.map((scenario) => ({
        item: scenario,
        weight: scenario.weight * (recentCats.has(scenario.category) ? 0.4 : 1) * (scenario.security ? 0.9 : 1),
      })));
      if (!def) break;
      const incident = this.spawnScenario(def);
      if (incident) {
        director.cycleSeen = pool === repeats && restartCycleOnRepeat ? [def.id] : [...seen.add(def.id)];
        return incident;
      }
      pool.splice(pool.indexOf(def), 1);
    }
    return null;
  }

  private detectCollateral(): void {
    if (this.demo || this.practice) return;
    const s = this.s;
    if (s.t < s.director.collateralCooldown) return;
    const unexplained: string[] = [];
    for (const emp of s.employees) {
      if (!emp.present || emp.state !== 'working' || emp.blockedSince === null) continue;
      if (s.t - emp.blockedSince < 4) continue;
      const d = this.deviceOf(emp.id);
      if (!d || this.incidentFor(d.id)) continue;
      unexplained.push(d.id);
    }
    if (!unexplained.length) return;
    const open = s.incidents.find((i) => i.scenario === 'collateral' && i.status !== 'resolved');
    if (open) {
      for (const d of unexplained) if (!open.affectedDevs.includes(d)) open.affectedDevs.push(d);
      return;
    }
    const recent = s.changes.filter((c) => s.t - c.t < 30 && !/^(write memory|ipconfig|clear)/.test(c.what));
    const sev = unexplained.length >= 8 ? 1 : unexplained.length >= 3 ? 2 : 3;
    const inc = this.spawnScenario({ ...COLLATERAL, severity: sev as 1 | 2 | 3, inject: () => ({ data: { changes: recent.map((c) => `${this.dev(c.dev)?.name ?? c.dev}: ${c.what}`) }, affected: [...unexplained] }) }, { delay: 1 });
    if (inc) inc.severity = sev as Incident['severity'];
    s.director.collateralCooldown = s.t + 10;
  }

  private incidentTick(): void {
    const s = this.s;
    for (const inc of s.incidents) {
      if (inc.status === 'resolved') continue;
      const def = scenarioById(inc.scenario);
      if (!def) continue;
      const training = s.tutorial.active && inc.id === s.tutorial.incidentId;
      if (inc.status === 'latent' && inc.reportedAt !== null && s.t >= inc.reportedAt) {
        const userDetect = def.detect === 'users';
        const anyPresent = inc.affectedDevs.length === 0 || inc.affectedDevs.some((d) => {
          const o = this.ownerOf(d);
          return !o || this.employee(o.id)?.present;
        });
        if (training || !userDetect || anyPresent) this.openIncident(inc);
        else inc.reportedAt = s.t + 5;
      }
      def.tick?.(this, inc);
      if (inc.status !== 'open') continue;
      // checklist
      if (def.checkItem) for (const c of inc.checklist) c.done = def.checkItem(this, inc, c.id);
      const fixed = def.resolved(this, inc);
      if (!def.checkItem) {
        for (const c of inc.checklist) c.done = c.id === 'verify' ? false : fixed;
      }
      if (fixed) {
        if (inc.fixedSince === null) {
          inc.fixedSince = s.t;
          inc.timeline.push({ t: s.t, msg: 'Service appears restored (awaiting verification)' });
          this.feed(`${inc.id}: monitoring/users indicate service is restored — verify and close it.`, 'good');
          this.toast({ kind: 'good', title: `${inc.id} looks fixed — verify to close`, incidentId: inc.id });
          if (training) this.flag('incident-fixed');
        } else if (!training && s.t - inc.fixedSince > 45) {
          this.closeIncident(inc, false);
          continue;
        }
      } else inc.fixedSince = null;
      // SLA escalation (the clock runs in business hours; security incidents run 24/7)
      const mod = minuteOfDay(s.t);
      if (inc.security || (!isWeekend(s.t) && mod >= 420 && mod < 1110)) inc.slaElapsed = (inc.slaElapsed ?? 0) + 1;
      if (training) inc.slaElapsed = Math.min(inc.slaElapsed, SLA[inc.severity] * 0.6);
      const elapsed = inc.slaElapsed;
      const sla = SLA[inc.severity];
      const level = elapsed > sla * 2 ? 2 : elapsed > sla ? 1 : 0;
      if (level > inc.escalations && !fixed) {
        inc.escalations = level;
        if (level === 1) {
          inc.breached = true;
          s.stats.breaches++;
          s.satisfaction = Math.max(0, s.satisfaction - (inc.statusUpdates ? 2 : 4));
          this.managerMsg(`${inc.id} breached its SLA`, `"${inc.title}" has been open for ${fmtDuration(elapsed)} (SLA ${fmtDuration(sla)} for ${SEV_LABEL[inc.severity]}). People are blocked. What's the plan?\n\n— Dana`, 'escalation');
        } else {
          s.satisfaction = Math.max(0, s.satisfaction - (inc.statusUpdates ? 3 : 6));
          if (inc.severity > 1) inc.severity = (inc.severity - 1) as Incident['severity'];
          this.managerMsg(`${inc.id} escalated to ${SEV_LABEL[inc.severity]}`, `This is now seriously affecting the business. I've escalated "${inc.title}" to ${SEV_LABEL[inc.severity]}. Drop everything else.\n\n— Dana`, 'escalation');
        }
        const msg = def.escalate?.(this, inc, level);
        if (msg) {
          inc.timeline.push({ t: s.t, msg });
          this.feed(`${inc.id}: ${msg}`, inc.security ? 'security' : 'bad');
          this.toast({ kind: inc.security ? 'security' : 'bad', title: `${inc.id} escalated`, body: msg, incidentId: inc.id });
        }
      }
    }
    if (!this.practice && s.satisfaction <= 0 && !s.gameOver && !s.sandboxMode) {
      s.gameOver = true;
      s.speed = 0;
      this.minuteAcc = 0;
      this.managerMsg('We need to talk', "I'm sorry, but the last few days have cost us too much. We're letting you go. (Game over — start a new game, or keep playing in sandbox mode.)", 'review');
    }
  }

  ticketProbes(inc: Incident) {
    const def = scenarioById(inc.scenario);
    return def && !this.demo ? probesFor(responsePlan(def, inc)) : [];
  }

  runTicketProbe(id: string, index: number): ActionResult {
    const inc = this.openIncidents().find((incident) => incident.id === id);
    const probe = inc && this.ticketProbes(inc)[index];
    if (!inc || !probe) return { ok: false, msg: 'This test is unavailable.' };
    const result = this.capturePackets(() => probe.run(this, inc));
    const evidence = (inc.response ??= { evidence: [] }).evidence;
    const recent = evidence.slice().reverse().find((entry) => entry.label === probe.label);
    if (!recent || recent.detail !== result.detail || this.now - recent.t >= 1) {
      evidence.push({ label: probe.label, t: this.now, ...result });
      if (evidence.length > 24) evidence.shift();
    }
    this.touch();
    return { ok: true, msg: result.detail };
  }

  recordImpact(id: string, impact: Impact): void {
    const inc = this.openIncidents().find((incident) => incident.id === id);
    if (!inc || this.demo || !Object.hasOwn(IMPACT, impact)) return;
    (inc.response ??= { evidence: [] }).impact = impact;
    this.touch();
  }

  recordTicketNotes(id: string, notes: string): void {
    const inc = this.openIncidents().find((incident) => incident.id === id);
    if (!inc || this.demo) return;
    (inc.response ??= { evidence: [] }).notes = notes.slice(0, 300);
    this.touch();
  }

  escalateTicket(id: string, team: Team): ActionResult {
    const inc = this.openIncidents().find((incident) => incident.id === id);
    if (!inc || this.demo || !Object.hasOwn(TEAMS, team)) return { ok: false, msg: 'This handoff is unavailable.' };
    const response = inc.response ??= { evidence: [] };
    if (response.team) return { ok: false, msg: 'A handoff is already recorded.' };
    if (team === 'isp' && scenarioById(inc.scenario)?.response?.team === 'isp') {
      return this.performAction('isp-gw', 'isp-ticket');
    }
    response.team = team;
    response.handoff = { t: this.now, observations: response.evidence.length };
    inc.timeline.push({ t: this.now, msg: `Assigned to ${TEAMS[team]} with ${response.evidence.length} recorded observations` });
    this.touch();
    return { ok: true, msg: `Assigned to ${TEAMS[team]}.` };
  }

  verifyIncident(id: string): ActionResult {
    const inc = this.s.incidents.find((i) => i.id === id);
    if (!inc || inc.status !== 'open') return { ok: false, msg: 'Incident is not open.' };
    const def = scenarioById(inc.scenario)!;
    if (this.capturePackets(() => def.resolved(this, inc))) {
      this.closeIncident(inc, true);
      return { ok: true, msg: `${inc.id} verified and closed.` };
    }
    inc.verifyAttempts++;
    this.s.satisfaction = Math.max(0, this.s.satisfaction - 1);
    const why = def.whyNot?.(this, inc) || 'The service is not restored yet.';
    inc.timeline.push({ t: this.s.t, msg: `Verification failed: ${why}` });
    this.feed(`${inc.id}: verification failed — ${why}`, 'bad');
    return { ok: false, msg: why };
  }

  private closeIncident(inc: Incident, verified: boolean): void {
    const s = this.s;
    const def = scenarioById(inc.scenario)!;
    inc.status = 'resolved';
    inc.resolvedAt = s.t;
    inc.verified = verified;
    inc.rootCause = def.rootCause(inc, this);
    inc.fixSummary = def.fix(inc, this);
    const elapsed = inc.slaElapsed ?? s.t - (inc.reportedAt ?? inc.createdAt);
    const sla = SLA[def.severity];
    const base = { 1: 400, 2: 250, 3: 150, 4: 100 }[def.severity];
    const tf = Math.max(0.45, 1.45 - 0.45 * elapsed / sla);
    const hp = (s.settings.hintMode === 'free' ? 0.75 : 0.85) ** inc.hintsUsed;
    const vp = Math.max(0.5, 1 - 0.1 * inc.verifyAttempts);
    let score = Math.round(base * tf * hp * vp * (verified ? 1 : 0.5));
    if (!this.demo) {
      const plan = responsePlan(def, inc);
      const report = inc.response ??= { evidence: [] };
      const impact = typeof plan.impact === 'function' ? plan.impact(this, inc) : plan.impact;
      report.expected = { impact, team: plan.team };
      report.points = {
        impact: report.impact === impact ? 25 : 0,
        evidence: new Set(report.evidence.map((entry) => entry.label)).size >= 2 ? 25 : report.evidence.length ? 10 : 0,
        escalation: report.team === plan.team ? 25 : 0,
        recovery: verified ? 25 : 0,
      };
      score += Object.values(report.points).reduce((total, points) => total + points, 0);
    }
    if (verified && inc.data.linkedShift) {
      score += 50;
      inc.timeline.push({ t: s.t, msg: 'Shared cause verified for the linked shift (+50 points)' });
    }
    inc.payout = this.budgetAward(({ 1: 300, 2: 230, 3: 170, 4: 120 })[inc.severity] * (verified ? 1 : 0.55));
    s.budget += inc.payout;
    inc.score = score;
    s.score += score;
    s.stats.resolved++;
    if (inc.security) s.stats.securityResolved++;
    const inSla = elapsed <= sla;
    s.satisfaction = Math.min(100, s.satisfaction + (verified ? (inSla ? (inc.severity <= 2 ? 6 : 3) : 1) : 0.5));
    if (inSla && verified) s.hintTokens++;
    inc.timeline.push({ t: s.t, msg: verified ? `Verified and closed (+${score} pts)` : `Auto-closed without verification (+${score} pts)` });
    def.cleanup?.(this, inc);
    this.feed(`${inc.id} ${verified ? 'resolved' : 'auto-closed (unverified)'} in ${fmtDuration(s.t - (inc.reportedAt ?? inc.createdAt))} — +${score} pts. Root cause: ${inc.rootCause}`, 'good');
    this.toast({ kind: 'good', title: `${inc.id} closed · +${score} pts · +${money(inc.payout)}`, body: inc.rootCause, incidentId: inc.id });
    if (inSla && inc.severity <= 2 && verified && chance(s.rng.misc, 0.7)) this.managerMsg(`Nice work on ${inc.id}`, `Thanks for sorting out "${inc.title}" so quickly (${fmtDuration(elapsed)}). That's exactly what we need.\n\n— Dana`, 'praise');
    // follow-up: unsaved configuration on devices you changed
    const touched = new Set(s.changes.filter((c) => c.t >= inc.createdAt - 1).map((c) => c.dev));
    for (const dv of touched) {
      const d = this.dev(dv);
      if (d?.ios && isUnsaved(d) && !s.tasks.some((t) => !t.done && t.check === 'saved' && t.checkArgs.dev === dv)) {
        this.addTask({ title: `Save the running configuration on ${d.name}`, detail: `You changed ${d.name} while working on ${inc.id}. Unsaved changes are lost if the switch reboots (power blips happen — there's no UPS yet). Use 'copy running-config startup-config' or 'write memory'.`, kind: 'followup', incidentId: inc.id, check: 'saved', checkArgs: { dev: dv }, reward: 1, due: null, requester: null });
      }
    }
    if (inc.scenario === 'rogue-dhcp' && !s.tasks.some((t) => t.check === 'snooping')) this.addTask({ title: 'Harden SW-DQA with DHCP snooping', detail: "Prevent rogue DHCP servers: 'ip dhcp snooping', 'ip dhcp snooping vlan 20,30', and 'ip dhcp snooping trust' on the uplink Gi1/1/1.", kind: 'followup', incidentId: inc.id, check: 'snooping', checkArgs: {}, reward: 2, due: null, requester: null });
    if (s.tutorial.active && inc.id === s.tutorial.incidentId && verified) {
      this.flag('incident-fixed');
      this.flag('incident-verified');
    }
    this.emit({ type: 'incident-closed' });
  }

  useHint(id: string): ActionResult {
    const inc = this.s.incidents.find((i) => i.id === id);
    if (!inc || inc.status !== 'open') return { ok: false, msg: 'Incident is not open.' };
    if (inc.hintsUsed >= 3) return { ok: false, msg: 'All hints already revealed.' };
    if (this.s.settings.hintMode === 'earned') {
      if (this.s.hintTokens <= 0) return { ok: false, msg: 'No hint tokens left. Earn them by resolving incidents within SLA (or switch hint mode in Settings).' };
      this.s.hintTokens--;
    }
    inc.hintsUsed++;
    this.s.stats.hintsUsed++;
    this.touch();
    return { ok: true, msg: '' };
  }

  hintsFor(inc: Incident): string[] {
    const def = scenarioById(inc.scenario);
    return def ? def.hints(inc, this).slice(0, inc.hintsUsed) : [];
  }

  manualRefs(inc: Incident): string[] {
    return scenarioById(inc.scenario)?.manual ?? [];
  }

  statusUpdate(id: string): ActionResult {
    const inc = this.s.incidents.find((i) => i.id === id);
    if (!inc || inc.status !== 'open') return { ok: false, msg: 'Incident is not open.' };
    if (this.s.t - (inc.data._lastUpdate as number ?? -999) < 15) return { ok: false, msg: 'You just sent an update — give it a few minutes.' };
    inc.data._lastUpdate = this.s.t;
    inc.statusUpdates++;
    if (inc.statusUpdates <= 2) this.s.satisfaction = Math.min(100, this.s.satisfaction + 1);
    inc.timeline.push({ t: this.s.t, msg: 'Status update sent to the manager' });
    this.managerMsg(`Re: ${inc.id}`, pick(this.s.rng.misc, ['Thanks for the update — keep me posted.', "Appreciated. I'll let the department heads know you're on it.", 'Got it. Shout if you need anything approved.']) + '\n\n— Dana', 'info');
    return { ok: true, msg: 'Status update sent.' };
  }

  askRestart(id: string): ActionResult {
    const inc = this.s.incidents.find((i) => i.id === id);
    if (!inc || inc.status !== 'open') return { ok: false, msg: 'Incident is not open.' };
    let n = 0;
    for (const d of inc.affectedDevs) {
      const dev = this.dev(d);
      if (!dev || !(dev.kind === 'pc' || dev.kind === 'laptop')) continue;
      const emp = dev.ownerId ? this.employee(dev.ownerId) : undefined;
      if (emp && !emp.present) continue;
      this.reloadDevice(d);
      n++;
    }
    inc.timeline.push({ t: this.s.t, msg: `Asked ${n} affected user(s) to restart` });
    this.feed(`${inc.id}: asked ${n} user(s) to restart their computers.`, 'info');
    return { ok: true, msg: n ? `${n} user(s) are restarting (PCs re-request DHCP when they boot).` : 'No affected users are at their desks.' };
  }

  // ===========================================================================
  // Device actions (physical / GUI)

  performAction(devId: string, action: string, args: Record<string, unknown> = {}): ActionResult {
    const d = this.dev(devId);
    if (!d) return { ok: false, msg: 'Device not found' };
    const s = this.s;
    const done = (msg: string, change = true): ActionResult => {
      if (change) this.recordChange(devId, msg);
      this.touch();
      return { ok: true, msg };
    };
    const linkFor = (ifName?: string) => {
      const i = ifName ? d.ifaces.find((x) => x.name === ifName) : d.ifaces[0];
      return i ? this.engine.linkOf(i.id) : null;
    };
    switch (action) {
      case 'power-toggle': {
        if (d.kind === 'isp') return { ok: false, msg: 'The ISP device is managed by the provider.' };
        d.powered = !d.powered;
        if (!d.powered) {
          if (d.ios) restoreStartup(d);
          this.shells.delete(devId);
        }
        this.invalidate();
        return done(d.powered ? 'powered on' : 'powered off');
      }
      case 'power-cycle':
        if (d.kind === 'isp') return { ok: false, msg: 'The ISP device is managed by the provider.' };
        this.reloadDevice(devId);
        return done('power-cycled');
      case 'reseat-cable': {
        const l = linkFor(args.iface as string | undefined);
        if (!l) return { ok: false, msg: 'No cable connected here.' };
        if (l.status === 'unplugged') {
          l.status = 'ok';
          this.invalidate();
          return done('reseated cable');
        }
        return { ok: true, msg: l.status === 'ok' ? 'The cable is firmly seated; nothing changed.' : 'The cable is seated, but it looks damaged — it needs replacing.' };
      }
      case 'replace-cable': {
        const l = linkFor(args.iface as string | undefined);
        if (!l) return { ok: false, msg: 'No cable connected here.' };
        const item = l.medium === 'fiber' ? 'fiber' : 'cable';
        if ((s.inventory[item] ?? 0) <= 0) return { ok: false, msg: `No spare ${item === 'fiber' ? 'fiber patch/SFP' : 'patch cables'} in stock — buy some in the Shop.` };
        s.inventory[item]--;
        l.status = 'ok';
        this.invalidate();
        return done(`replaced ${l.medium} cable`);
      }
      case 'replace-optic': {
        const i = d.ifaces.find((x) => x.name === args.iface);
        if (!i || i.type !== 'sfp') return { ok: false, msg: 'Select an SFP (fiber) port.' };
        if ((s.inventory.fiber ?? 0) <= 0) return { ok: false, msg: 'No spare optic in stock — buy "Fiber patch + SFP" in the Shop.' };
        s.inventory.fiber--;
        i.hwFault = 'none';
        const l = this.engine.linkOf(i.id);
        if (l) l.status = 'ok';
        this.engine.log(devId, `%SFF8472-5-THRESHOLD_VIOLATION: ${i.name}: Rx power low alarm cleared`);
        this.invalidate();
        return done(`replaced optic in ${i.name}`);
      }
      case 'replace-psu': {
        if (!d.powerFault) return { ok: true, msg: 'The power supply is working fine.' };
        if ((s.inventory.psu ?? 0) <= 0) return { ok: false, msg: 'No spare PSU — buy one in the Shop.' };
        s.inventory.psu--;
        d.powerFault = false;
        this.invalidate();
        return done('replaced power supply');
      }
      case 'move-cable': {
        const from = d.ifaces.find((x) => x.name === args.from);
        const to = d.ifaces.find((x) => x.name === args.to);
        if (!from || !to) return { ok: false, msg: 'Pick both ports.' };
        if (this.engine.linkOf(to.id)) return { ok: false, msg: `${to.name} already has a cable.` };
        const l = this.engine.linkOf(from.id);
        if (!l) return { ok: false, msg: `No cable on ${from.name}.` };
        if ((from.type === 'sfp') !== (to.type === 'sfp')) return { ok: false, msg: 'Copper and fiber ports are not interchangeable.' };
        const end = l.a.dev === devId && l.a.iface === from.name ? l.a : l.b;
        end.iface = to.name;
        to.wallPort = from.wallPort;
        from.wallPort = undefined;
        this.invalidate();
        return done(`moved cable ${from.name} → ${to.name}`);
      }
      case 'remove-device': {
        if (d.kind !== 'rogue' && d.id !== 'signage-lobby') return { ok: false, msg: 'Only unknown/unauthorised devices can be removed.' };
        const name = d.model;
        this.removeDevice(devId);
        this.feed(`Removed ${name} from the network.`, 'security');
        this.recordChange(devId, `removed device (${name})`);
        return { ok: true, msg: `Removed ${name}.` };
      }
      case 'restart-service':
      case 'start-service':
      case 'stop-service': {
        const r = this.restartService(devId, String(args.svc), action === 'stop-service' ? 'stop' : action === 'start-service' ? 'start' : 'restart');
        this.invalidate();
        return r.ok ? { ok: true, msg: `${args.svc} ${action.split('-')[0]}ed.` } : r;
      }
      case 'free-disk': {
        const gb = this.freeDisk(devId);
        this.invalidate();
        return { ok: true, msg: gb > 0 ? `Freed ${gb.toFixed(1)} GB of old logs.` : 'Disk usage is already healthy.' };
      }
      case 'dns-set': {
        const z = d.server?.dnsZone;
        if (!z) return { ok: false, msg: 'Not a DNS server.' };
        const name = String(args.name).toLowerCase().trim();
        const type = (args.type === 'CNAME' ? 'CNAME' : 'A') as 'A' | 'CNAME';
        const value = String(args.value).trim().toLowerCase();
        if (!name.endsWith('.corp.local')) return { ok: false, msg: 'Names must end in .corp.local' };
        if (type === 'A' && !isValidIp(value)) return { ok: false, msg: 'An A record needs a valid IPv4 address.' };
        const rec = z.find((r) => r.name === name);
        if (rec) Object.assign(rec, { type, value });
        else z.push({ name, type, value });
        this.serverLog(devId, `named[812]: zone corp.local/IN: ${name} ${type} ${value} (reloaded)`);
        this.invalidate();
        return done(`DNS ${name} ${type} ${value}`);
      }
      case 'dns-delete': {
        const z = d.server?.dnsZone;
        if (!z) return { ok: false, msg: 'Not a DNS server.' };
        const i = z.findIndex((r) => r.name === args.name);
        if (i >= 0) z.splice(i, 1);
        this.invalidate();
        return done(`DNS delete ${args.name}`);
      }
      case 'ap-set': {
        if (!d.ap) return { ok: false, msg: 'Not an access point.' };
        if (args.channel !== undefined) {
          const ch = Number(args.channel);
          if (!Number.isInteger(ch) || ch < 1 || ch > 11) return { ok: false, msg: 'Channel must be 1–11 (2.4 GHz).' };
          d.ap.channel = ch;
        }
        if (args.txPower) d.ap.txPower = args.txPower as 'low' | 'medium' | 'high';
        if (args.radioOn !== undefined) d.ap.radioOn = !!args.radioOn;
        this.invalidate();
        return done(`AP ch ${d.ap.channel}, power ${d.ap.txPower}, radio ${d.ap.radioOn ? 'on' : 'off'}`);
      }
      case 'printer-set': {
        if (!d.printer || !d.host) return { ok: false, msg: 'Not a printer.' };
        const ip = String(args.ip);
        const mask = String(args.mask);
        const gw = String(args.gateway);
        if (!isValidIp(ip) || !isValidMask(mask) || !isValidIp(gw)) return { ok: false, msg: 'Enter a valid IPv4 address, subnet mask and gateway.' };
        applyStatic(this.engine, devId, { ip, mask, gateway: gw, dns: d.host.dns });
        return done(`printer static ${ip}`);
      }
      case 'printer-clear': {
        if (d.printer) {
          d.printer.jobs = 0;
          d.printer.status = d.printer.status === 'jam' ? 'ready' : d.printer.status;
        }
        return done('printer queue cleared', false);
      }
      case 'save-config': {
        if (!d.ios) return { ok: false, msg: 'Not a configurable network device.' };
        d.ios.startup = snapshotConfig(d);
        this.engine.log(devId, '%SYS-5-CONFIG_I: Configured from console by netadmin on vty0 (10.10.99.50)');
        return done('write memory');
      }
      case 'pc-renew': {
        if (!d.host?.dhcp) return { ok: false, msg: 'DHCP is not enabled on this adapter.' };
        const r = dhcpRenew(this.engine, devId);
        this.recordChange(devId, 'ipconfig /renew');
        return { ok: r.ok, msg: r.ok ? `Lease renewed: ${d.ifaces[0].ip}` : `Renew failed: ${r.reason}` };
      }
      case 'pc-release':
        if (!d.host?.dhcp) return { ok: false, msg: 'DHCP is not enabled on this adapter.' };
        dhcpRelease(this.engine, devId);
        return done('ipconfig /release');
      case 'pc-dhcp':
        if (!d.host) return { ok: false, msg: 'No IP settings.' };
        enableDhcp(this.engine, devId);
        return done('set adapter to DHCP');
      case 'pc-static': {
        if (!d.host) return { ok: false, msg: 'No IP settings.' };
        const ip = String(args.ip ?? '');
        const mask = String(args.mask ?? '');
        const gw = String(args.gateway ?? '');
        const dns = (args.dns as string[] | undefined) ?? [];
        if (!isValidIp(ip) || !isValidMask(mask)) return { ok: false, msg: 'Enter a valid IPv4 address and subnet mask.' };
        if (gw && !isValidIp(gw)) return { ok: false, msg: 'Gateway is not a valid IPv4 address.' };
        for (const x of dns) if (x && !isValidIp(x)) return { ok: false, msg: `DNS server "${x}" is not a valid IPv4 address.` };
        applyStatic(this.engine, devId, { ip, mask, gateway: gw, dns: dns.filter(Boolean) });
        return done(`static IP ${ip}/${mask} gw ${gw || 'none'}`);
      }
      case 'pc-adapter': {
        d.ifaces[0].shutdown = !args.enabled;
        this.invalidate();
        return done(`network adapter ${args.enabled ? 'enabled' : 'disabled'}`);
      }
      case 'edr-scan':
        if (!this.hasUpgrade('edr')) return { ok: false, msg: 'Requires EDR licences (Shop → Security).' };
        if (!d.pc) return { ok: false, msg: 'Not an endpoint.' };
        d.pc.scanUntil = s.t + 8;
        return done('EDR full scan started (≈8 min)', false);
      case 'edr-isolate':
      case 'edr-release':
        if (!this.hasUpgrade('edr')) return { ok: false, msg: 'Requires EDR licences (Shop → Security).' };
        if (!d.pc) return { ok: false, msg: 'Not an endpoint.' };
        d.pc.edrIsolated = action === 'edr-isolate';
        this.invalidate();
        return done(d.pc.edrIsolated ? 'EDR network isolation ON' : 'EDR network isolation released');
      case 'reimage': {
        if (!d.pc) return { ok: false, msg: 'Not an endpoint.' };
        const dur = this.hasUpgrade('edr') ? 25 : 45;
        d.pc.reimageUntil = s.t + dur;
        d.bootUntil = s.t + dur;
        if (d.host) {
          d.host.dhcp = true;
          d.host.dnsFromDhcp = true;
          d.host.leaseExpires = 0;
          d.host.lastDhcpAttempt = -999;
        }
        this.invalidate();
        return done(`re-image started (${dur} min)`);
      }
      case 'isp-ticket': {
        if (!this.demo) {
          const incident = this.openIncidents().find((inc) => scenarioById(inc.scenario)?.response?.team === 'isp');
          if (incident) {
            const report = incident.response ??= { evidence: [] };
            if (!report.team) {
              report.team = 'isp';
              report.handoff = { t: this.now, observations: report.evidence.length };
              incident.timeline.push({ t: this.now, msg: `Provider ticket filed with ${report.evidence.length} recorded observations` });
              this.touch();
            }
          }
        }
        if (s.net.ispTicketOpen) return { ok: true, msg: 'A ticket is already open with the ISP.' };
        s.net.ispTicketOpen = true;
        const priority = this.hasUpgrade('isp-priority');
        if (s.net.ispLoss && s.net.ispLoss.repairAt === null) s.net.ispLoss.repairAt = s.t + (priority ? 6 : 12);
        if (s.net.ispOutage) s.ispRestoreAt = Math.min(s.ispRestoreAt, s.t + (priority ? range(s.rng.misc, 12, 22) : range(s.rng.misc, 25, 45)));
        this.feed('Opened ticket #CX-48817 with the ISP.', 'info');
        return done('opened ISP ticket', false);
      }
      case 'isp-filter': {
        if (s.net.ispUpstreamFilter) return { ok: true, msg: 'Upstream filtering is already active.' };
        if (s.budget < 500) return { ok: false, msg: `Emergency upstream filtering costs ${money(500)} — not enough budget.` };
        s.budget -= 500;
        s.net.ispUpstreamFilter = true;
        this.feed(`ISP enabled emergency upstream filtering (${money(500)}).`, 'security');
        return done('ISP upstream filtering requested', false);
      }
      default:
        return { ok: false, msg: `Unknown action ${action}` };
    }
  }

  // ===========================================================================
  // Shop

  shopBlock(item: ShopItem): string | null {
    if (item.kind === 'upgrade' && this.s.purchases.includes(item.id)) return 'Already purchased.';
    const net = this.s.net;
    if (item.id === 'isp-750' && net.ispMbps >= 750) return 'Your primary circuit already meets this speed.';
    if (item.id === 'lte-backup' && net.lteBackup) return 'A standby circuit is already active.';
    return this.s.budget < item.price ? `Not enough budget (${money(this.s.budget)} available).` : null;
  }

  buy(itemId: string): ActionResult {
    const item = SHOP.find((x) => x.id === itemId);
    if (!item) return { ok: false, msg: 'Unknown item' };
    const s = this.s;
    const blocked = this.shopBlock(item);
    if (blocked) return { ok: false, msg: blocked };
    s.budget -= item.price;
    if (item.kind === 'consumable') {
      for (const [part, quantity] of Object.entries(item.stock ?? { [itemId]: item.qty ?? 1 })) {
        s.inventory[part] = (s.inventory[part] ?? 0) + quantity;
      }
    } else {
      s.purchases.push(itemId);
      this.applyUpgrade(itemId);
    }
    this.feed(`Purchased: ${item.name} (${money(item.price)}).`, 'good');
    this.flag('shop-bought');
    this.touch();
    return { ok: true, msg: `Purchased ${item.name}.` };
  }

  private applyUpgrade(id: string): void {
    const net = this.s.net;
    switch (id) {
      case 'redundant-uplinks': {
        const pairs: [string, string, string][] = [
          ['sw-eng', 'GigabitEthernet1/1/5', '10,70,99'],
          ['sw-dqa', 'GigabitEthernet1/1/6', '20,30,70,99'],
          ['sw-office', 'GigabitEthernet1/1/7', '40,50,70,99'],
        ];
        for (const [swId, corePort, allowed] of pairs) {
          const a = this.dev(swId).ifaces.find((i) => i.name === 'GigabitEthernet1/1/2')!;
          const b = this.dev('core-sw1').ifaces.find((i) => i.name === corePort)!;
          for (const [i, desc] of [
            [a, 'UPLINK-2 to CORE-SW1'],
            [b, `DOWNLINK-2 to ${this.dev(swId).name}`],
          ] as [Iface, string][]) {
            Object.assign(i, { mode: 'trunk', nativeVlan: 998, allowedVlans: allowed, shutdown: false, description: desc, portfast: false, bpduguard: false, dhcpSnoopTrust: true, hwFault: 'none' });
          }
          connect(net, [swId, a.name], ['core-sw1', b.name], 'fiber', 'uplink');
          for (const dv of [swId, 'core-sw1']) this.dev(dv).ios!.startup = snapshotConfig(this.dev(dv));
        }
        break;
      }
      case 'isp-750':
      case 'isp-1g':
        net.ispMbps = id === 'isp-750' ? 750 : 1000;
        this.engine.iface('fw-edge', 'GigabitEthernet0/0/0')!.description = `OUTSIDE - ISP circuit ${net.ispMbps}M`;
        break;
      case 'lte-150':
        net.lteBackup = true;
        net.standbyMbps = 150;
        break;
      case 'edge-firewall':
        this.dev('fw-edge').model = 'Edge Firewall (high capacity)';
        net.firewallCapacity = 2;
        break;
      case 'ap-refresh':
        for (const ap of Object.values(net.devices).filter((device) => device.ap)) {
          ap.model = 'Office Wi-Fi 6 AP';
          ap.ap!.rangePx *= 1.15;
          ap.ap!.drawW -= 6;
          ap.poeW -= 6;
        }
        break;
      case 'backup-limit':
        net.backupRateLimit = 0.2;
        break;
      case 'lte-backup':
        net.lteBackup = true;
        break;
      case 'poe-injectors':
        for (const ap of ['ap-mtg', 'ap-lobby']) this.dev(ap).ap!.injectorPowered = true;
        break;
      case 'sw-office-upgrade': {
        const sw = this.dev('sw-office');
        sw.model = 'C9200-24P';
        sw.ios!.poeBudgetW = 370;
        break;
      }
      case 'training':
        this.s.hintTokens += 4;
        this.s.satisfaction = Math.min(100, this.s.satisfaction + 5);
        break;
      case 'ids': {
        // block known C2 infrastructure at the edge
        const acl = this.dev('fw-edge').ios!.acls.find((a) => a.name === 'INSIDE-OUT');
        if (acl) {
          let seq = 1;
          for (const h of this.engine.publicHosts().filter((x) => x.malicious)) {
            if (!acl.entries.some((e) => e.dst.ip === h.ip)) acl.entries.unshift({ seq: seq++, action: 'deny', proto: 'ip', src: { any: true, ip: '0.0.0.0', wildcard: '255.255.255.255' }, srcPort: null, dst: { any: false, ip: h.ip, wildcard: '0.0.0.0' }, dstPort: null, log: true, hits: 0, remark: 'IPS threat-intel block' });
          }
          acl.entries.sort((a, b) => a.seq - b.seq);
          this.dev('fw-edge').ios!.startup = snapshotConfig(this.dev('fw-edge'));
        }
        break;
      }
    }
    this.invalidate();
  }

  // ===========================================================================
  // Inbox / tasks / manager

  addEmail(m: Omit<Email, 'id' | 't' | 'read' | 'starred' | 'archived'>): void {
    const email: Email = { ...m, id: `em${this.s.seq++}`, t: this.s.t, read: false, starred: false, archived: false };
    this.s.inbox.push(email);
    if (this.s.inbox.length > 250) this.s.inbox.splice(0, this.s.inbox.length - 250);
    if (m.kind !== 'noise' && m.kind !== 'chat') this.toast({ kind: m.kind === 'security' ? 'security' : 'email', title: `✉ ${m.fromName}: ${m.subject}`, incidentId: m.incidentId ?? undefined });
  }

  addTask(t: Omit<Task, 'id' | 't' | 'done' | 'doneAt' | 'failed'>): void {
    this.s.tasks.push({ ...t, id: `tk${this.s.seq++}`, t: this.s.t, done: false, doneAt: null, failed: false });
    this.touch();
  }

  budgetAward(base: number): number {
    const rankFactor = 1 + (rankProgress(this.s.score).level - 1) * 0.06;
    const confidenceFactor = 0.75 + this.s.satisfaction * 0.0045;
    return Math.round(base * rankFactor * confidenceFactor);
  }

  taskPayout(task: Task): number {
    if (task.done) return task.payout ?? (task.reward >= 50 ? task.reward : 0);
    const base = task.reward >= 50 ? task.reward : task.kind === 'followup' ? 75 : 0;
    return this.budgetAward(base);
  }

  private addWorkOrders(day: number): void {
    const s = this.s;
    if (this.demo || isWeekend(s.t) || (s.lastWorkOrderDay ?? -1) >= day) return;
    s.lastWorkOrderDay = day;
    const shift = Math.floor(day / 7) * 5 + day % 7;
    for (let slot = 0; slot < 2; slot++) {
      const key = workOrderKey(shift * 2 + slot, s.seed);
      const order = workOrder(key)!;
      this.addTask({
        title: order.title, detail: order.detail, kind: 'request', incidentId: null, check: 'work-order',
        checkArgs: { key }, due: day * MIN_PER_DAY + 1110, reward: 100 + slot * 15, requester: 'NOC shift lead',
      });
    }
  }

  runWorkOrder(id: string): ActionResult {
    const task = this.s.tasks.find((item) => item.id === id);
    if (!task || task.check !== 'work-order' || task.done || task.failed) return { ok: false, msg: 'This check is unavailable.' };
    const order = workOrder(String(task.checkArgs.key));
    if (!order || !this.capturePackets(() => order.test(this.engine))) return { ok: false, msg: order?.detail ?? 'This check is unavailable.' };
    this.completeTask(task);
    return { ok: true, msg: `Check passed. Added ${money(task.payout ?? 0)} to the budget.` };
  }

  private completeTask(task: Task): void {
    const s = this.s;
    const payout = this.taskPayout(task);
    task.done = true;
    task.doneAt = s.t;
    task.payout = payout;
    s.budget += payout;
    s.satisfaction = Math.min(100, s.satisfaction + (task.check === 'work-order' ? 1 : task.kind === 'request' ? 3 : Math.min(2, task.reward)));
    const points = task.check === 'work-order' ? 45 : task.kind === 'request' ? 120 : 40;
    s.score += points;
    this.feed(`Task complete: ${task.title} (+${points} pts, +${money(payout)})`, 'good');
    this.toast({ kind: 'good', title: `Task done: ${task.title} · +${money(payout)}` });
    this.touch();
  }

  private addRequestTasks(): void {
    const s = this.s;
    const day = dayIndex(s.t);
    this.addWorkOrders(day);
    if (day === 0 && !s.tasks.some((t) => t.check === 'provision')) {
      this.addTask({
        title: 'Provision desk ENG-11 for a new engineer',
        detail: `Sam Rivera starts tomorrow at desk ENG-11 (SW-ENG Gi1/0/11). Put the port in VLAN 10, give it a description, and bring it up ('no shutdown').`,
        kind: 'request',
        incidentId: null,
        check: 'provision',
        checkArgs: { sw: 'sw-eng', port: 'GigabitEthernet1/0/11', vlan: 10 },
        due: 1440 + 9 * 60,
        reward: 300,
        requester: 'People Ops',
      });
    }
    if (day === 1 && !s.tasks.some((t) => t.check === 'blockhost')) {
      this.addTask({
        title: 'Block a known-malicious domain at the firewall',
        detail: `Security asks you to block all traffic from inside to 185.220.101.47 (update-check.xyz) on FW-EDGE. Add a deny entry ABOVE the permit in the INSIDE-OUT ACL.`,
        kind: 'request',
        incidentId: null,
        check: 'blockhost',
        checkArgs: { ip: '185.220.101.47' },
        due: 2 * 1440 + 17 * 60,
        reward: 250,
        requester: 'Fatima Haddad (Security)',
      });
    }
    if (day === 2 && !s.tasks.some((t) => t.check === 'provision' && t.checkArgs.port === 'GigabitEthernet1/0/7')) {
      this.addTask({
        title: 'Provision desk DSN-07 for a contractor',
        detail: `A design contractor sits at DSN-07 (SW-DQA Gi1/0/7) from tomorrow. Configure the port as an access port in VLAN 20, add a description and enable it.`,
        kind: 'request',
        incidentId: null,
        check: 'provision',
        checkArgs: { sw: 'sw-dqa', port: 'GigabitEthernet1/0/7', vlan: 20 },
        due: 3 * 1440 + 9 * 60,
        reward: 300,
        requester: 'Kenji Sato (Design Lead)',
      });
    }
  }

  private tasksTick(): void {
    const s = this.s;
    for (const t of s.tasks) {
      if (t.done || t.failed) continue;
      let ok = false;
      if (t.check === 'saved') {
        const d = this.dev(String(t.checkArgs.dev));
        ok = !!d && !isUnsaved(d);
      } else if (t.check === 'provision') {
        const p = this.dev(String(t.checkArgs.sw)).ifaces.find((i) => i.name === t.checkArgs.port)!;
        ok = !p.shutdown && p.mode === 'access' && p.accessVlan === t.checkArgs.vlan && p.description.trim().length > 0 && !p.description.includes('spare desk');
      } else if (t.check === 'blockhost') {
        const fw = this.dev('fw-edge');
        const acl = fw.ios!.acls.find((a) => a.name === 'INSIDE-OUT');
        ok = !!acl && !!this.engine.aclDenies(fw, 'INSIDE-OUT', { src: '10.10.10.21', dst: String(t.checkArgs.ip), proto: 'tcp', port: 443 }, false) && !this.engine.aclDenies(fw, 'INSIDE-OUT', { src: '10.10.10.21', dst: '140.82.112.3', proto: 'tcp', port: 443 }, false);
      } else if (t.check === 'snooping') {
        const sw = this.dev('sw-dqa');
        ok = sw.ios!.dhcpSnooping.enabled && sw.ios!.dhcpSnooping.vlans.includes(30) && !!sw.ifaces.find((i) => i.name === 'GigabitEthernet1/1/1')?.dhcpSnoopTrust;
      }
      if (ok) {
        this.completeTask(t);
      } else if (t.due && s.t > t.due) {
        t.failed = true;
        if (t.check !== 'work-order') s.satisfaction = Math.max(0, s.satisfaction - 3);
        if (t.check !== 'work-order') this.feed(`Task overdue: ${t.title}`, 'bad');
      }
    }
  }

  private powerBlip(): void {
    const sw = pick(this.s.rng.misc, ['sw-eng', 'sw-dqa', 'sw-office']);
    const d = this.dev(sw);
    const lost = isUnsaved(d);
    this.reloadDevice(sw);
    this.feed(`02:13 power blip: ${d.name} rebooted (no UPS).${lost ? ' Unsaved configuration changes were LOST.' : ''}`, lost ? 'bad' : 'info');
    if (lost) this.managerMsg('Power blip overnight', `Facilities says we had a short power dip at 02:13 and ${d.name} rebooted. I'm told any changes that weren't saved to startup-config were lost. Might be worth looking at a UPS.\n\n— Dana`, 'warning');
  }

  private dailyReport(): void {
    const s = this.s;
    const day = dayIndex(s.t);
    s.lastDailyReport = day;
    const avg = s.prodSamples.n ? s.prodSamples.sum / s.prodSamples.n : s.productivity;
    const todays = s.incidents.filter((i) => dayIndex(i.createdAt) === day);
    const resolved = todays.filter((i) => i.status === 'resolved').length;
    const open = s.incidents.filter((i) => i.status !== 'resolved').length;
    const breaches = todays.filter((i) => i.breached).length;
    const allowance = this.budgetAward(500);
    s.budget += allowance;
    if (this.hasUpgrade('noc-coaching')) s.hintTokens++;
    s.satisfaction = Math.max(0, Math.min(100, s.satisfaction + Math.max(-5, Math.min(5, (avg - 80) / 4))));
    const upgradeResults = s.shiftUpgradeResults?.filter((result) => dayIndex(result.t) === day) ?? [];
    s.shiftUpgradeResults = [];
    s.days.push({ day, avgProductivity: Math.round(avg), incidentsResolved: resolved, incidentsOpen: open, slaBreaches: breaches, allowance, score: s.score, upgradeResults });
    const tone = avg >= 90 ? 'Great day.' : avg >= 75 ? 'Solid day overall.' : avg >= 60 ? 'A rough day — people lost a lot of time.' : 'That was a bad day for the business.';
    this.managerMsg(`Day ${day + 1} wrap-up`, `${tone}\n\n• Average productivity: ${Math.round(avg)}%\n• Incidents resolved today: ${resolved}${breaches ? ` (${breaches} breached SLA)` : ''}\n• Still open: ${open}\n• Tomorrow's IT allowance: +${money(allowance)}\n\nBudget is now ${money(s.budget)}.${s.satisfaction < 35 ? "\n\nI'll be honest — I'm worried. We need fewer outages." : ''}\n\n— Dana`, 'budget');
    if (upgradeResults.length) {
      const details = upgradeResults.map((result) => (SHOP.find((item) => item.id === result.id)?.name ?? result.id) + ': ' + result.detail);
      this.managerMsg('Upgrade results for day ' + (day + 1), details.join('\n\n'), 'info');
    }
    this.flag('day-ended');
  }

  /** Fast-forward to the next working morning (stops if an incident opens). */
  skipToMorning(): void {
    const s = this.s;
    const isMorning = () => !isWeekend(s.t) && minuteOfDay(s.t) >= 400 && minuteOfDay(s.t) < 420;
    if (this.skipping || s.gameOver || isMorning()) return;
    this.skipping = true;
    this.minuteAcc = 0;
    this.subStep = 0;
    s.t = Math.floor(s.t);
    const seen = new Set(this.openIncidents().map((inc) => inc.id));
    try {
      for (let elapsed = 0; elapsed < 4 * MIN_PER_DAY && !isMorning(); elapsed++) {
        updateMovement(this, 1);
        s.t += 1;
        this.minuteTick();
        if (s.gameOver || this.openIncidents().some((inc) => !seen.has(inc.id))) break;
      }
    } finally {
      this.skipping = false;
      this.notify();
    }
  }

  // ===========================================================================
  // Test helpers: apply a scripted scenario solution

  runSolution(steps: SolutionStep[]): void {
    for (const st of steps) {
      if ('cli' in st) {
        const sh = this.getShell(st.cli)!;
        for (const c of st.cmds) sh.run(c);
      } else if ('act' in st) {
        const r = this.performAction(st.dev, st.act, st.args ?? {});
        if (!r.ok) throw new Error(`action ${st.act} failed: ${r.msg}`);
      } else if ('renew' in st) {
        for (const d of st.renew) dhcpRenew(this.engine, d);
      } else if ('wait' in st) {
        for (let k = 0; k < st.wait; k++) {
          this.s.t += 1;
          this.minuteTick();
        }
      }
    }
  }

  // ===========================================================================
  // Persistence

  serialize(): string {
    const devices = Object.fromEntries(Object.entries(this.s.net.devices).map(([id, d]) => [id, d.logs.length > 120 ? { ...d, logs: d.logs.slice(-120) } : d]));
    return JSON.stringify({ ...this.s, frameRemainder: Math.max(0, this.minuteAcc), net: { ...this.s.net, devices } });
  }

  /** Writes the desktop autosave file. */
  save(): boolean {
    if (!desktop || this.practice) return false;
    let ok = false;
    try {
      ok = desktop.writeSave(this.serialize());
    } catch {
      ok = false;
    }
    if (ok) this.lastSavedAt = Date.now();
    for (const fn of this.saveListeners) fn(ok);
    return ok;
  }

  onSaved(fn: (ok: boolean) => void): () => void {
    this.saveListeners.add(fn);
    return () => this.saveListeners.delete(fn);
  }

  static load(): Game | null {
    const bridge = desktop;
    if (!bridge) return null;
    // Older desktop builds stored progress in the Electron window's local storage.
    const candidates = [
      { read: () => bridge.readSave(), legacy: false },
      { read: () => bridge.readSave(true), legacy: false },
      { read: () => localStorage.getItem(LEGACY_DESKTOP_SAVE_KEY), legacy: true },
    ];
    for (const { read, legacy } of candidates) {
      try {
        const raw = read();
        if (!raw) continue;
        const st = JSON.parse(raw) as GameState;
        if (st.version > SAVE_VERSION) return null;
        if (st.version !== SAVE_VERSION) continue;
        if (!Number.isFinite(st.t) || !Number.isInteger(st.speed) || st.speed < 0 || st.speed >= SPEEDS.length) continue;
        // The constructor only reads part of the save. Check the data used by
        // the first render and simulation tick before accepting this candidate.
        if (!st.settings || !st.stats || !st.rng?.misc || !st.director || !st.prodSamples || !st.inventory ||
            !st.net?.devices || !st.net.links || !st.tutorial?.flags ||
            ![st.score, st.budget, st.productivity, st.satisfaction].every(Number.isFinite) ||
            ![st.employees, st.meetings, st.incidents, st.inbox, st.tasks, st.purchases,
              st.prodHistory, st.manager, st.changes, st.feed, st.days].every(Array.isArray)) continue;
        const game = new Game(st);
        if (legacy) {
          if (!game.save()) return null;
          try {
            localStorage.removeItem(LEGACY_DESKTOP_SAVE_KEY);
          } catch {
            // The new file is already on disk even if storage cleanup fails.
          }
        }
        return game;
      } catch {
        // A damaged file should not stop the next candidate from loading.
      }
    }
    return null;
  }

  // ===========================================================================
  // UI helpers

  clockLabel(): string {
    return fmtClock(this.s.t);
  }

  employeeAt(empId: string) {
    return { r: rosterOf(empId), e: this.employee(empId)!, desk: deskOf(empId) };
  }

  equipPos(id: string) {
    return EQUIP_POS[id];
  }

  get managerId(): string {
    return MANAGER_ID;
  }

  randomFloat(): number {
    return next(this.s.rng.misc);
  }
}
