import { mkdirSync, mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SCENARIOS } from '../src/incidents/scenarios';
import { Game } from '../src/sim/game';
import type { GameState } from '../src/sim/types';
import { StartScreen } from '../src/ui/StartScreen';

const platform = vi.hoisted(() => ({ desktop: { readSave: vi.fn(), writeSave: vi.fn() }, browser: false }));
vi.mock('../src/core/platform', () => ({
  get desktop() { return platform.browser ? null : platform.desktop; },
}));

const require = createRequire(import.meta.url);
const { createSaveStore } = require('../electron/save-store.cjs') as {
  createSaveStore: (directory: string, legacyDirectory?: string) => {
    file: string;
    read: (fromBackup?: boolean) => string | null;
    write: (json: string, preserveBackup?: boolean) => boolean;
  };
};

const newGame = () => Game.create(8, { tutorial: false, reproducible: true, hintMode: 'earned' });

describe('saves', () => {
  it('shows Continue only when the main menu loads a usable save', () => {
    const save = newGame().serialize();
    vi.stubGlobal('window', { location: { search: '' } });
    vi.stubGlobal('document', { querySelector: () => null });
    vi.stubGlobal('localStorage', { getItem: () => null });
    const renderMenu = () => renderToStaticMarkup(createElement(StartScreen, { onStart: vi.fn() }));
    try {
      platform.desktop.readSave.mockReturnValue(null);
      expect(renderMenu()).not.toContain('data-menu-item="continue"');
      platform.desktop.readSave.mockReturnValue('{"version":4}');
      expect(renderMenu()).not.toContain('data-menu-item="continue"');
      platform.desktop.readSave.mockImplementation((backup?: boolean) => backup ? save : null);
      expect(renderMenu()).toContain('data-menu-item="continue"');
    } finally {
      platform.desktop.readSave.mockReset();
      vi.unstubAllGlobals();
    }
  });

  it('lists every Practice Lab scenario and opens advanced deep links in the browser menu', () => {
    platform.browser = true;
    vi.stubGlobal('window', { location: { search: '?scenario=ospf-area-mismatch' } });
    vi.stubGlobal('document', { querySelector: () => null });
    try {
      const menu = renderToStaticMarkup(createElement(StartScreen, { onStart: vi.fn() }));
      expect(menu).toContain('START PRACTICE');
      expect(menu).not.toContain('data-menu-item="continue"');
      expect(menu).toContain('value="ospf-area-mismatch" selected=""');
      for (const scenario of SCENARIOS) expect(menu).toContain(`value="${scenario.id}"`);
    } finally {
      vi.unstubAllGlobals();
      platform.browser = false;
    }
  });

  it('keeps legacy progress until its save file has been written', () => {
    const game = newGame();
    const cleanup = vi.fn();
    vi.stubGlobal('localStorage', { getItem: () => game.serialize(), removeItem: cleanup });
    platform.desktop.readSave.mockReturnValue(null);
    platform.desktop.writeSave.mockReturnValueOnce(false).mockReturnValueOnce(true);
    try {
      expect(Game.load()).toBeNull();
      expect(cleanup).not.toHaveBeenCalled();
      expect(Game.load()?.s.seed).toBe(game.s.seed);
      expect(platform.desktop.writeSave).toHaveBeenCalledTimes(2);
      expect(cleanup).toHaveBeenCalledOnce();
    } finally {
      platform.desktop.readSave.mockReset();
      platform.desktop.writeSave.mockReset();
      vi.unstubAllGlobals();
    }
  });

  it('takes a complete snapshot after each incident closes', () => {
    const game = newGame();
    const scenario = SCENARIOS.find(({ id }) => id === 'port-shutdown')!;
    const checkpoints: string[] = [];
    game.onEvent(({ type }) => {
      if (type === 'incident-closed') checkpoints.push(game.serialize());
    });

    for (let count = 1; count <= 2; count++) {
      expect(game.startPractice(scenario)).toBe(true);
      const incident = game.openIncidents()[0];
      game.runSolution(scenario.solution(incident, game));
      expect(game.verifyIncident(incident.id).ok).toBe(true);

      expect(checkpoints).toHaveLength(count);
      const saved = JSON.parse(checkpoints[count - 1]) as GameState;
      expect(saved.incidents.filter(({ verified }) => verified)).toHaveLength(count);
      expect(saved.stats.resolved).toBe(count);
      expect(saved.score).toBe(game.s.score);
    }
  });

  it('keeps live device logs intact when creating a smaller snapshot', () => {
    const game = newGame();
    for (let i = 0; i < 160; i++) game.engine.log('core-sw1', 'Log line ' + i);
    const logs = game.dev('core-sw1').logs;
    const before = logs.slice();
    const snapshot = JSON.parse(game.serialize()) as GameState;
    expect(logs).toEqual(before);
    expect(snapshot.net.devices['core-sw1'].logs).toEqual(before.slice(-120));
  });

  it('loads the backup when the primary save has invalid game data', () => {
    const game = newGame();
    const raw = game.serialize();
    platform.desktop.readSave.mockImplementation((backup?: boolean) => backup ? raw : JSON.stringify({ ...game.s, speed: 99 }));
    expect(Game.load()?.s.seed).toBe(game.s.seed);
    expect(platform.desktop.readSave).toHaveBeenCalledWith(true);
  });

  it('falls back when a primary save parses but is missing collections used in play', () => {
    const game = newGame();
    const backup = game.serialize();
    const damaged = JSON.stringify({ ...game.s, seed: 9, settings: null, inbox: null });
    platform.desktop.readSave.mockImplementation((fromBackup?: boolean) => fromBackup ? backup : damaged);
    expect(Game.load()?.s.seed).toBe(game.s.seed);
  });

  it('falls back when a saved device is missing its logs', () => {
    const game = newGame();
    const backup = game.serialize();
    const damaged = JSON.parse(backup) as GameState;
    damaged.seed++;
    Reflect.deleteProperty(damaged.net.devices['core-sw1'], 'logs');
    platform.desktop.readSave.mockImplementation((fromBackup?: boolean) =>
      fromBackup ? backup : JSON.stringify(damaged),
    );

    const recovered = Game.load();
    expect(recovered?.s.seed).toBe(game.s.seed);
    expect(recovered?.serialize()).toBe(backup);
  });

  it('preserves a recovered backup through the first successful autosave', () => {
    const directory = mkdtempSync(join(tmpdir(), 'packet-patrol-recovery-'));
    const store = createSaveStore(directory);
    const game = newGame();
    const original = game.serialize();
    const pending = store.file + '.tmp';
    platform.desktop.readSave.mockImplementation(store.read);
    platform.desktop.writeSave.mockImplementation(store.write);

    try {
      expect(store.write(original)).toBe(true);
      game.s.t++;
      expect(store.write(game.serialize())).toBe(true);
      const damaged = JSON.stringify({ ...game.s, speed: 99 });
      writeFileSync(store.file, damaged, 'utf8');

      const recovered = Game.load()!;
      expect(recovered.s.t).toBe(game.s.t - 1);
      recovered.s.t += 2;
      mkdirSync(pending);
      expect(recovered.save()).toBe(false);
      expect(store.read(true)).toBe(original);
      rmdirSync(pending);

      expect(recovered.save()).toBe(true);
      const repaired = recovered.serialize();
      expect(store.read()).toBe(repaired);
      expect(store.read(true)).toBe(original);

      recovered.s.t++;
      expect(recovered.save()).toBe(true);
      expect(store.read(true)).toBe(repaired);
    } finally {
      platform.desktop.readSave.mockReset();
      platform.desktop.writeSave.mockReset();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('ignores existing browser saves and leaves browser storage untouched', () => {
    const game = newGame();
    const storage = { getItem: vi.fn(() => game.serialize()), setItem: vi.fn() };
    platform.browser = true;
    vi.stubGlobal('localStorage', storage);
    try {
      expect(Game.load()).toBeNull();
      expect(game.save()).toBe(false);
      expect(storage.getItem).not.toHaveBeenCalled();
      expect(storage.setItem).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      platform.browser = false;
    }
  });

  it('imports earlier desktop saves once and preserves progress in the new folder', () => {
    const root = mkdtempSync(join(tmpdir(), 'packet-patrol-migration-'));
    const legacy = join(root, 'previous');
    const current = join(root, 'Packet Patrol');
    const oldStore = createSaveStore(legacy);
    const game = newGame();
    const first = game.serialize();
    game.s.t++;
    const second = game.serialize();
    try {
      expect(oldStore.write(first)).toBe(true);
      expect(oldStore.write(second)).toBe(true);
      const migrated = createSaveStore(current, legacy);
      expect(migrated.read()).toBe(second);
      expect(migrated.read(true)).toBe(first);
      game.s.t++;
      const third = game.serialize();
      expect(migrated.write(third)).toBe(true);
      expect(createSaveStore(current, legacy).read()).toBe(third);
      expect(oldStore.read()).toBe(second);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps a valid backup across duplicate writes, damage, and a failed replace', () => {
    const directory = mkdtempSync(join(tmpdir(), 'packet-patrol-test-'));
    const store = createSaveStore(directory);
    const pending = store.file + '.tmp';
    const game = newGame();
    const first = game.serialize();
    game.s.t++;
    const second = game.serialize();
    game.s.t++;
    const third = game.serialize();
    let blockPrimary = false;
    try {
      expect(store.write(first)).toBe(true);
      expect(store.write(second)).toBe(true);
      expect(store.write(second)).toBe(true);
      expect(store.read(true)).toBe(first);
      writeFileSync(store.file, '{"version":4}', 'utf8');
      expect(store.read()).toBeNull();
      expect(store.write('{"unexpected":true}')).toBe(false);
      expect(store.read(true)).toBe(first);
      expect(store.write(third)).toBe(true);
      expect(store.read()).toBe(third);
      expect(store.read(true)).toBe(first);
      mkdirSync(pending);
      blockPrimary = true;
      expect(store.write(second)).toBe(false);
      expect(store.read()).toBe(third);
    } finally {
      if (blockPrimary) rmdirSync(pending);
      else rmSync(pending, { force: true });
      for (const name of ['autosave.json', 'autosave.backup.json', 'autosave.backup.json.tmp']) rmSync(join(directory, name), { force: true });
      rmdirSync(directory);
    }
  });
});
