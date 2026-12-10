import { shuffle, type RngState } from '../core/rng';

export interface Track {
  title: string;
  bpm: number;
  chords: readonly (readonly number[])[];
  melody: readonly (number | null)[];
  voice: OscillatorType;
  bassPattern: readonly number[];
}

export const TRACKS: readonly Track[] = [
  { title: 'Early Shift', bpm: 88, chords: [[50, 53, 57, 60], [46, 50, 53, 57], [48, 52, 55, 59], [45, 48, 52, 55]],
    melody: [5, null, 7, 9, null, 7, 5, null, 3, 5, null, 7, 9, null, 7, 5], voice: 'triangle', bassPattern: [0, 4] },
  { title: 'Streetlights', bpm: 78, chords: [[45, 48, 52, 55], [41, 45, 48, 52], [48, 52, 55, 59], [43, 47, 50, 53]],
    melody: [8, null, null, 6, 4, null, 6, null, 8, 11, null, 8, 6, null, 4, null], voice: 'sine', bassPattern: [0, 3, 6] },
  { title: 'Cable Run', bpm: 106, chords: [[48, 52, 55, 59], [45, 48, 52, 55], [50, 53, 57, 60], [43, 47, 50, 53]],
    melody: [4, 6, 8, null, 7, 6, null, 4, 7, null, 9, 8, null, 6, 5, null], voice: 'triangle', bassPattern: [0, 2, 5, 6] },
  { title: 'Quiet Floor', bpm: 71, chords: [[53, 57, 60, 64], [52, 55, 59, 62], [50, 53, 57, 60], [48, 52, 55, 57]],
    melody: [7, null, 6, null, 5, null, 4, null, 3, null, 5, 6, null, null, 7, null], voice: 'sine', bassPattern: [0, 5] },
  { title: 'Last Ticket', bpm: 96, chords: [[47, 50, 54, 57], [43, 47, 50, 54], [50, 54, 57, 61], [45, 49, 52, 55]],
    melody: [null, 3, 5, 8, null, 6, 5, null, 4, 5, null, 7, 8, null, 5, 3], voice: 'triangle', bassPattern: [0, 3, 4, 7] },
];

export function shuffleTracks(rng: RngState, previous: Track | null): Track[] {
  const tracks = shuffle(rng, [...TRACKS]);
  if (tracks[0] === previous) [tracks[0], tracks[1]] = [tracks[1], tracks[0]];
  return tracks;
}
