import { useEffect, useRef, useState } from 'react';
import MainMenu, { type MainMenuItem } from '@/components/ui/8bit-main-menu';
import { money } from '../core/money';
import { desktop } from '../core/platform';
import { makeRng, shuffle } from '../core/rng';
import { fmtClock, fmtDay } from '../core/time';
import { ADVANCED_SCENARIOS } from '../incidents/advanced';
import { OPERATIONS_SCENARIOS } from '../incidents/operations';
import { FIREWALL_SCENARIOS } from '../incidents/firewall';
import { DEMO_SCENARIOS, SCENARIOS } from '../incidents/scenarios';
import { Game, rankFor } from '../sim/game';
import { gameIconUrl, Icon } from './icons';
import { useLanguage } from './Language';

const practiceScenarios = desktop
  ? [...DEMO_SCENARIOS, ...ADVANCED_SCENARIOS, ...OPERATIONS_SCENARIOS, ...FIREWALL_SCENARIOS]
  : DEMO_SCENARIOS;

export function StartScreen({ onStart }: { onStart: (g: Game, incidentId?: string) => void }) {
  const { t, language } = useLanguage();
  const [saved] = useState(() => Game.load());
  const [practiceOrder] = useState(() => shuffle(makeRng(Math.floor(Math.random() * 2 ** 32)), [...practiceScenarios]));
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
  const [confirmNew, setConfirmNew] = useState(false);
  const [startError, setStartError] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    menuRef.current?.querySelector<HTMLButtonElement>('button[data-menu-item]')?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!confirmNew) return;
    const t = window.setTimeout(() => setConfirmNew(false), 4000);
    return () => window.clearTimeout(t);
  }, [confirmNew]);

  const start = () => {
    const sd = seed ? Number(seed) >>> 0 : (Math.random() * 2 ** 32) >>> 0;
    const practice = practiceScenarios.find((scenario) => scenario.id === practiceId);
    const g = Game.create(sd, { tutorial: !practice && tutorial, reproducible: repro, hintMode, demo: !desktop });
    if (practice && !g.startPractice(practice)) {
      setConfirmNew(false);
      setStartError('The practice incident failed to start. Choose another incident or try a new game.');
      return;
    }
    if (desktop && !g.save() && saved) {
      setConfirmNew(false);
      setStartError('Save failed. Continue your previous game or try again.');
      return;
    }
    onStart(g, practice ? g.openIncidents()[0]?.id : undefined);
  };

  const items: MainMenuItem[] = [
    ...(saved ? [{ id: 'continue', label: t('Continue').toLocaleUpperCase(language), variant: 'xp' as const, action: () => onStart(saved), hint: `Resume ${fmtDay(saved.s.t)} ${fmtClock(saved.s.t)}` }] : []),
    {
      id: 'new',
      label: t(confirmNew ? 'Overwrite save?' : practiceId ? 'Start practice' : 'New game').toLocaleUpperCase(language),
      variant: confirmNew ? 'destructive' : saved ? 'default' : 'xp',
      action: () => (saved && !confirmNew ? setConfirmNew(true) : start()),
      hint: saved ? 'Starts over and replaces your saved game (click twice)' : 'Start your first shift',
    },
    { id: 'practice', label: t('Practice Incidents').toLocaleUpperCase(language), expanded: showPractice, variant: 'secondary', action: () => {
      if (showPractice) setPracticeId('');
      setShowPractice(!showPractice);
    }, hint: 'Choose a CCNA incident to open at the start of your next game' },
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
        {!desktop && (
          <a className="start-website" href="../index.html">
            <Icon name="arrowLeft" size={16} />
            <span>Back to website</span>
          </a>
        )}
      </header>
      <div className="start-layout">
        <section className="start-copy">
          <p className="start-edition">{desktop ? 'Windows edition' : 'Browser demo'}</p>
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
                <label htmlFor="practice-incident">{t('First incident')}</label>
                <select id="practice-incident" className="min-w-0 justify-self-stretch truncate" aria-describedby="practice-incident-help" value={practiceId} onChange={(e) => setPracticeId(e.target.value)}>
                  <option value="">{t('Normal shift')}</option>
                  {practiceOrder.map((scenario) => <option key={scenario.id} value={scenario.id}>{t(scenario.name)}</option>)}
                </select>
                <p id="practice-incident-help" className="m-0 text-sm text-muted-foreground">{t('Choose an incident, then select Start practice.')}</p>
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
              {desktop ? `${SCENARIOS.length} scenarios. Progress saves to this PC.` : `${DEMO_SCENARIOS.length} demo scenarios. Progress resets on refresh.`}
            </p>
          </MainMenu>
        </div>
      </div>
      <footer className="start-footer"><span>Brightloop office floor plan</span><span>Mouse + keyboard</span></footer>
    </main>
  );
}
