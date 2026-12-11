import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import MainMenu, { type MainMenuItem } from '@/components/ui/8bit-main-menu';
import { gameAudio } from '../audio/audio';
import { money } from '../core/money';
import { desktop } from '../core/platform';
import { fmtClock, fmtDay } from '../core/time';
import { DEMO_SCENARIOS, SCENARIOS } from '../incidents/scenarios';
import { Game, rankFor } from '../sim/game';
import { gameIconUrl, Icon } from './icons';
import { useLanguage } from './Language';

const practiceScenarios = desktop ? SCENARIOS : DEMO_SCENARIOS;
const practiceTopics = [...new Set(practiceScenarios.map((scenario) => scenario.category))].sort();

export function StartScreen({ onStart }: { onStart: (g: Game, incidentId?: string) => void }) {
  const { t, language } = useLanguage();
  const { muted } = useSyncExternalStore(gameAudio.subscribe, gameAudio.getPreferences, gameAudio.getPreferences);
  const [saved, setSaved] = useState(() => Game.load());
  const [requestedPractice] = useState(() => {
    const id = new URLSearchParams(window.location.search).get('scenario');
    return !desktop && practiceScenarios.some((scenario) => scenario.id === id) ? id ?? '' : '';
  });
  const [tutorial, setTutorial] = useState(true);
  const [hintMode, setHintMode] = useState<'earned' | 'free'>('earned');
  const [seed, setSeed] = useState('');
  const [repro, setRepro] = useState(false);
  const [options, setOptions] = useState(false);
  const [showPractice, setShowPractice] = useState(!!requestedPractice);
  const [practiceId, setPracticeId] = useState(requestedPractice);
  const [topic, setTopic] = useState('');
  const [difficulty, setDifficulty] = useState('');
  const visibleScenarios = practiceScenarios.filter((scenario) =>
    (!topic || scenario.category === topic) && (!difficulty || String(Math.min(2, scenario.minDay)) === difficulty),
  );
  const selectedScenario = showPractice && visibleScenarios.find((scenario) => scenario.id === practiceId);
  const [confirmNew, setConfirmNew] = useState(false);
  const [startError, setStartError] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    menuRef.current?.querySelector<HTMLButtonElement>('button[data-menu-item]')?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!desktop) return;
    const refreshSave = () => {
      setSaved(Game.load());
      setConfirmNew(false);
    };
    window.addEventListener('focus', refreshSave);
    return () => window.removeEventListener('focus', refreshSave);
  }, []);
  useEffect(() => {
    if (!confirmNew) return;
    const t = window.setTimeout(() => setConfirmNew(false), 4000);
    return () => window.clearTimeout(t);
  }, [confirmNew]);

  const start = () => {
    const sd = seed ? Number(seed) >>> 0 : (Math.random() * 2 ** 32) >>> 0;
    const g = selectedScenario
      ? Game.createPractice(sd, selectedScenario, !desktop)
      : Game.create(sd, { tutorial, reproducible: repro, hintMode, demo: !desktop });
    if (!g) {
      setConfirmNew(false);
      setStartError('The practice incident failed to start. Choose another incident or try a new game.');
      return;
    }
    if (desktop && !g.practice && !g.save() && saved) {
      setConfirmNew(false);
      setStartError('Save failed. Continue your previous game or try again.');
      return;
    }
    onStart(g, g.practice ? g.openIncidents()[0]?.id : undefined);
  };

  const resume = () => {
    const currentSave = Game.load();
    if (currentSave) onStart(currentSave);
    else {
      setSaved(null);
      setConfirmNew(false);
    }
  };

  const items: MainMenuItem[] = [
    ...(saved ? [{ id: 'continue', label: t('Continue').toLocaleUpperCase(language), variant: 'xp' as const, action: resume, hint: `Resume ${fmtDay(saved.s.t)} ${fmtClock(saved.s.t)}` }] : []),
    {
      id: 'new',
      label: t(confirmNew ? 'Overwrite save?' : selectedScenario ? 'Start practice' : 'New game').toLocaleUpperCase(language),
      variant: confirmNew ? 'destructive' : saved && !selectedScenario ? 'default' : 'xp',
      action: () => (saved && !selectedScenario && !confirmNew ? setConfirmNew(true) : start()),
      hint: selectedScenario ? 'Opens a separate practice session' : saved ? 'Starts over and replaces your saved game (click twice)' : 'Start your first shift',
    },
    { id: 'practice', label: t('Practice Lab').toLocaleUpperCase(language), expanded: showPractice, variant: 'secondary', action: () => {
      setConfirmNew(false);
      if (showPractice) setPracticeId('');
      setShowPractice(!showPractice);
    }, hint: 'Browse and replay troubleshooting scenarios' },
    { id: 'tutorial', label: t('Tutorial').toLocaleUpperCase(language), status: t(tutorial ? 'On' : 'Off').toLocaleUpperCase(language), variant: 'secondary', action: () => setTutorial((value) => !value), hint: 'A guided first incident - recommended for your first game' },
    {
      id: 'hints',
      label: t('Hints').toLocaleUpperCase(language),
      status: t(hintMode === 'earned' ? 'Earned' : 'Free').toLocaleUpperCase(language),
      variant: 'secondary',
      action: () => setHintMode((m) => (m === 'earned' ? 'free' : 'earned')),
      hint: 'Earned: hints cost tokens you win with fast fixes. Free: unlimited hints, lower scores.',
    },
    { id: 'options', label: t('Options').toLocaleUpperCase(language), expanded: options, variant: 'secondary', action: () => setOptions((o) => !o), hint: 'Seed and reproducible mode' },
    ...(desktop ? [{ id: 'quit', label: t('Quit').toLocaleUpperCase(language), variant: 'outline' as const, action: () => window.close(), hint: 'Close Packet Patrol (your game is saved)' }] : []),
  ];

  return (
    <main className="start">
      <header className="start-header">
        <div className="start-brand">
          <img src={gameIconUrl()} alt="" width={34} height={34} />
          <span>PACKET PATROL</span>
        </div>
        <div className="start-actions">
          <button type="button" className="start-website start-mute" data-audio-toggle aria-label="Mute sound" aria-pressed={muted} onClick={() => {
            gameAudio.setPreferences({ muted: !muted });
            if (muted) gameAudio.playFeedback('button');
          }}>
            <Icon name={muted ? 'soundOff' : 'soundOn'} size={16} />
            <span>Sound {muted ? 'off' : 'on'}</span>
          </button>
          {!desktop && (
            <a className="start-website" href="../index.html">
              <Icon name="arrowLeft" size={16} />
              <span>Back to website</span>
            </a>
          )}
        </div>
      </header>
      <div className="start-layout">
        <section className="start-copy">
          <p className="start-edition">{desktop ? 'Desktop edition' : 'Browser demo'}</p>
          <h1>PACKET<br />PATROL</h1>
          <p className="start-subtitle">{t('Office Network Engineer').toLocaleUpperCase(language)}</p>
          <p className="start-lede">Investigate outages, repair devices, and get the office back online.</p>
        </section>

        <div ref={menuRef} className="start-menu">
          <MainMenu items={items} title={t('Main Menu')} description={saved ? `SAVE: ${fmtDay(saved.s.t)} ${fmtClock(saved.s.t)}` : 'Day 01'}>

            {startError && <p className="tone-warn" role="alert">{startError}</p>}
            {saved && (
              <p className="retro mt-6 text-center text-[9px] leading-loose text-muted-foreground">
                {rankFor(saved.s.score).toLocaleUpperCase(language)}
                <br />
                SCORE {saved.s.score.toLocaleString()} · {money(saved.s.budget)} · {saved.s.stats.resolved} FIXED
              </p>
            )}
            {showPractice && (
              <div className="mt-6 grid grid-cols-1 gap-2">
                <div className="grid grid-cols-2 gap-2">
                  <label className="field">Topic
                    <select value={topic} onChange={(e) => { setTopic(e.target.value); setPracticeId(''); }}>
                      <option value="">All topics</option>
                      {practiceTopics.map((name) => <option key={name}>{name}</option>)}
                    </select>
                  </label>
                  <label className="field">Difficulty
                    <select value={difficulty} onChange={(e) => { setDifficulty(e.target.value); setPracticeId(''); }}>
                      <option value="">All difficulties</option>
                      <option value="0">Foundations</option>
                      <option value="1">Intermediate</option>
                      <option value="2">Advanced</option>
                    </select>
                  </label>
                </div>
                <label htmlFor="practice-incident">Incident</label>
                <select id="practice-incident" className="min-w-0 justify-self-stretch truncate" aria-describedby="practice-incident-help" value={practiceId} onChange={(e) => { setPracticeId(e.target.value); setConfirmNew(false); }}>
                  <option value="">{visibleScenarios.length ? 'Choose an incident' : 'No matching incidents'}</option>
                  {visibleScenarios.map((scenario) => <option key={scenario.id} value={scenario.id}>{t(scenario.name)}</option>)}
                </select>
                <p id="practice-incident-help" className="m-0 text-sm text-muted-foreground">Choose an incident, then select Start practice. Each lab runs separately from your career.</p>
              </div>
            )}
            {options && (
              <div className="mt-6 flex flex-col gap-3">
                <label className="field">
                  {t('Seed')}
                  <input type="text" className="mono" value={seed} placeholder="random" onChange={(e) => setSeed(e.target.value.replace(/\D/g, ''))} />
                </label>
                <label className="row">
                  <input type="checkbox" checked={repro} onChange={(e) => setRepro(e.target.checked)} /> {t('Reproducible mode')}
                </label>
              </div>
            )}
            <p className="start-menu-note">
              {desktop ? `${SCENARIOS.length} scenarios. Progress saves to this device.` : `${DEMO_SCENARIOS.length} demo scenarios. Progress resets on refresh.`}
            </p>
          </MainMenu>
        </div>
      </div>
      <footer className="start-footer"><span>Brightloop office floor plan</span><span>Mouse + keyboard</span></footer>
    </main>
  );
}
