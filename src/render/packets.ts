import type { PacketExchange, PacketLeg } from '../net/engine';
import type { NetState, Point } from '../net/model';
import type { Game } from '../sim/game';
import { cachedRoute } from './cables';

export type PacketMode = 'mine' | 'all' | 'off';

interface PacketRoute {
  points: Point[];
  lengths: number[];
  length: number;
}

const paths = new WeakMap<PacketLeg, PacketRoute>();
const REQUEST = '#54ecff';
const REPLY = '#a5ff94';
const DROP = '#ff727f';
const COMPANY = '#89adff';

function packetRoute(net: NetState, leg: PacketLeg): PacketRoute {
  const cached = paths.get(leg);
  if (cached) return cached;

  const points: Point[] = [];
  const addDevice = (id: string) => {
    const device = net.devices[id];
    if (device) points.push({ ...device.pos });
  };
  let current = leg.source;
  if (leg.viaWireless) {
    addDevice(current);
    current = leg.viaWireless;
    addDevice(current);
  }
  for (const id of leg.links) {
    const link = net.links[id];
    if (!link || (link.a.dev !== current && link.b.dev !== current)) break;
    const cable = cachedRoute(net, link);
    if (!cable) break;
    points.push(...(cable.from === current ? cable.pts : [...cable.pts].reverse()));
    current = link.a.dev === current ? link.b.dev : link.a.dev;
  }
  if (leg.wirelessDestination?.ap === current) {
    addDevice(current);
    addDevice(leg.wirelessDestination.device);
  }
  if (!points.length) addDevice(leg.end ?? leg.source);

  let length = 0;
  const lengths = points.map((point, index) => {
    const last = points[index - 1];
    if (last) length += Math.hypot(point.x - last.x, point.y - last.y);
    return length;
  });
  const route = { points: points.map((point) => ({ ...point })), lengths, length };
  paths.set(leg, route);
  return route;
}

function stroke(ctx: CanvasRenderingContext2D, points: Point[]): void {
  if (points.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
  ctx.stroke();
}

function pointAt(route: PacketRoute, progress: number): Point {
  const distance = progress * route.length;
  const index = route.lengths.findIndex((length) => length >= distance);
  if (index <= 0) return route.points[index === -1 ? route.points.length - 1 : 0];
  const before = route.points[index - 1];
  const after = route.points[index];
  const fraction = (distance - route.lengths[index - 1]) / (route.lengths[index] - route.lengths[index - 1]);
  return { x: before.x + (after.x - before.x) * fraction, y: before.y + (after.y - before.y) * fraction };
}

function dot(ctx: CanvasRenderingContext2D, point: Point, radius: number, color: string): void {
  ctx.beginPath();
  ctx.arc(point.x, point.y, radius, 0, 2 * Math.PI);
  ctx.fillStyle = color;
  ctx.fill();
}

function drawLeg(ctx: CanvasRenderingContext2D, leg: PacketLeg, route: PacketRoute, age: number, duration: number, color: string, reduced: boolean, scale: number, highlighted: boolean): void {
  if (!route.points.length || age < 0) return;
  const progress = reduced ? 1 : Math.min(1, age / duration);
  const point = pointAt(route, progress);
  const packetColor = leg.failed && progress === 1 ? DROP : color;
  if (highlighted) {
    ctx.save();
    // Gaps in the reply leave the request visible when they share a path.
    if (color === REPLY) ctx.setLineDash([10 * scale, 9 * scale]);
    ctx.strokeStyle = '#0c1220';
    ctx.lineWidth = 8 * scale;
    stroke(ctx, route.points);
    ctx.strokeStyle = color;
    ctx.lineWidth = 4 * scale;
    stroke(ctx, route.points);
    ctx.restore();

    dot(ctx, point, 10 * scale, '#0c1220');
    dot(ctx, point, 7.5 * scale, packetColor);
    dot(ctx, point, 3 * scale, '#ffffff');
    return;
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.2 * scale;
  ctx.globalAlpha *= 0.56;
  stroke(ctx, route.points);
  ctx.globalAlpha /= 0.56;
  dot(ctx, point, 5 * scale, '#192334');
  dot(ctx, point, 3.4 * scale, packetColor);
}

export function snapshotPacketRoutes(net: NetState, exchange: PacketExchange): void {
  packetRoute(net, exchange.request);
  if (exchange.reply) packetRoute(net, exchange.reply);
}

export function drawPackets(ctx: CanvasRenderingContext2D, game: Game, mode: PacketMode, reduced: boolean, time: number, zoom: number): void {
  if (mode === 'off') return;
  const net = game.s.net;
  const scale = 1 / zoom;
  const highlighted = mode === 'mine';
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (mode === 'all') {
    ctx.strokeStyle = COMPANY;
    ctx.lineWidth = 1.5 * scale;
    ctx.globalAlpha = 0.42;
    for (const [id, load] of game.e.linkLoad) {
      const link = net.links[id];
      const cable = load > 0 && link ? cachedRoute(net, link) : null;
      if (cable) stroke(ctx, cable.pts);
    }
    if (!reduced) {
      game.e.backgroundPackets.forEach((leg, index) => {
        const route = packetRoute(net, leg);
        if (!route.length) return;
        const phase = (time / 3 + index * 0.39) % 1;
        dot(ctx, pointAt(route, phase), 2.8 * scale, COMPANY);
      });
    }
  }

  const replay = game.packetReplay;
  const traces = replay && time - replay.started < 5 ? [replay] : game.packetExchanges;
  for (const { exchange, started } of traces) {
    const age = time - started;
    if (age < 0 || age >= 5) continue;
    const request = packetRoute(net, exchange.request);
    const transit = Math.max(0.6, Math.min(2.25, request.length / 450));
    ctx.globalAlpha = Math.min(1, 5 - age);
    drawLeg(ctx, exchange.request, request, age, transit, REQUEST, reduced, scale, highlighted);
    if (exchange.reply && (reduced || age >= transit)) {
      const reply = packetRoute(net, exchange.reply);
      drawLeg(ctx, exchange.reply, reply, reduced ? age : age - transit,
        Math.max(0.6, Math.min(2.25, reply.length / 450)), REPLY, reduced, scale, highlighted);
    }
  }
  ctx.restore();
}
