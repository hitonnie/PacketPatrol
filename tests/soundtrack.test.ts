import { expect, it } from 'vitest';
import { TRACKS, shuffleTracks } from '../src/audio/soundtrack';
import { makeRng } from '../src/core/rng';

it('plays each of the five tracks once per shuffled cycle with no boundary repeats', () => {
  const rng = makeRng(12345);
  const titles = new Set(TRACKS.map((track) => track.title));
  expect(titles.size).toBe(5);
  let previous = null as (typeof TRACKS)[number] | null;
  for (let cycle = 0; cycle < 30; cycle++) {
    const order = shuffleTracks(rng, previous);
    expect(new Set(order.map((track) => track.title))).toEqual(titles);
    expect(order[0]).not.toBe(previous);
    previous = order.at(-1)!;
  }
});
