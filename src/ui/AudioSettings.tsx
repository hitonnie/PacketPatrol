import { useSyncExternalStore } from 'react';
import { AUDIO_CHANNELS, gameAudio } from '../audio/audio';

export function AudioSettings() {
  const audio = useSyncExternalStore(gameAudio.subscribe, gameAudio.getPreferences);
  return (
    <section className="stack" aria-label="Audio settings">
      <div className="section-title">Audio</div>
      <label className="row">
        <input type="checkbox" data-audio-toggle checked={audio.muted} onChange={(event) => gameAudio.setPreferences({ muted: event.target.checked })} />
        Mute all sound
      </label>
      {AUDIO_CHANNELS.map(([id, name]) => (
        <label className="field" key={id}>
          <span className="row"><span className="grow">{name}</span><span className="mono">{audio[id]}%</span></span>
          <input type="range" min={0} max={100} value={audio[id]} aria-label={name}
            onChange={(event) => gameAudio.setPreferences({ [id]: Number(event.target.value) })} />
        </label>
      ))}
    </section>
  );
}
