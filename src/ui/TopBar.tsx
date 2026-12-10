import { useEffect, useId, useRef, useState } from 'react';
import { XpBar } from '@/components/ui/8bit-xp-bar';
import { money } from '../core/money';
import { AUTOSAVE_MS, desktop } from '../core/platform';
import { campaignDate, daylight, dayIndex, fmtClock, isWeekend, minuteOfDay } from '../core/time';
import { prodLevel, rankProgress, SPEEDS } from '../sim/game';
import { useGameTick, useUi } from './ctx';
import { useLanguage } from './Language';
import { Icon } from './icons';

const TONE_FILL: Record<string, string> = {
  good: '#3ecf6e',
  ok: '#9bd34a',
  warn: '#f5b70a',
  bad: '#ff8a3d',
  crit: '#ff5252',
};
const LEVEL_UP_MS = 6000;

export function TopBar() {
  const { t, language } = useLanguage();
  const { game, restart, setDrawer, showIncident } = useUi();
  useGameTick(game);
  const s = game.s;
  const p = Math.max(0, Math.min(100, s.productivity));
  const lvl = prodLevel(p);
  const hist = s.prodHistory.slice(-6);
  const trend = hist.length >= 2 ? hist[hist.length - 1] - hist[0] : 0;
  const mod = minuteOfDay(s.t);
  const night = daylight(s.t) < 0.4;
  const anyPresent = s.employees.some((e) => e.present);
  const canSkip = !anyPresent && (isWeekend(s.t) || mod >= 1110 || mod < 380);
  const sec = game.openIncidents().filter((i) => i.security);
  const sat = s.satisfaction;
  const satLabel = sat >= 75 ? 'Confident' : sat >= 50 ? 'Satisfied' : sat >= 30 ? 'Concerned' : 'Unhappy';
  const rank = rankProgress(s.score);
  const levelUp = useLevelUp(rank.level);
  const [statusOpen, setStatusOpen] = useState(false);
  const statusId = useId();
  const statusRef = useRef<HTMLDivElement>(null);
  const statusButton = useRef<HTMLButtonElement>(null);
  const changeSpeed = (speed: number) => {
    game.setSpeed(speed);
    game.notify();
  };

  useEffect(() => {
    if (!statusOpen) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!statusRef.current?.contains(target) && !statusButton.current?.contains(target)) setStatusOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [statusOpen]);
  return (
    <header className="topbar" role="banner" onKeyDown={(event) => {
      if (event.key === 'Escape' && statusOpen && statusButton.current?.offsetWidth) {
        event.preventDefault();
        event.stopPropagation();
        setStatusOpen(false);
        statusButton.current.focus();
      }
    }}>
      <div className="topbar-controls">
        <button
          type="button"
          className="btn ghost topbar-menu"
          onClick={() => {
            if (!restart()) game.toast({ kind: 'bad', title: 'Save failed. Your current game is still open.' });
          }}
          aria-label="Main menu"
          title={desktop && !game.practice ? 'Save and return to the main menu' : 'Main menu'}
        >
          <Icon name="door" size={20} />
        </button>
        <div className="clock">
          <Icon name={night ? 'moon' : 'sun'} size={22} style={{ color: night ? '#c7d2fe' : 'var(--gold)' }} title={t(night ? 'Night' : 'Day')} />
          <div className="stat">
            <small>{game.practice ? 'LAB · ' : ''}{t('Day {day}', { day: dayIndex(s.t) + 1 })}<span className="clock-weekday"> · {new Intl.DateTimeFormat(language, { weekday: 'short', timeZone: 'UTC' }).format(campaignDate(s.t))}</span></small>
            <span className="clock-time" aria-live="off">{fmtClock(s.t)}</span>
          </div>
        </div>
        <div className="speed-group" role="group" aria-label={t('Simulation speed')}>
          {SPEEDS.map((sp, i) => (
            <button key={sp} type="button" onClick={() => changeSpeed(i)} aria-pressed={s.speed === i} aria-label={i === 0 ? t('Pause') : undefined} title={i === 0 ? t('Pause (Space)') : `${sp}x (${i})`}>
              {i === 0 ? <Icon name="pause" size={16} /> : `${sp}x`}
            </button>
          ))}
        </div>
        <div className="topbar-actions">
          {sec.length > 0 && (
            <button className="sec-banner" onClick={() => showIncident(sec[0].id)} title={t('Security alerts ({count})', { count: sec.length })} aria-label={t('Security alerts ({count})', { count: sec.length })}>
              <Icon name="shield" size={17} /><span>{sec.length}</span>
            </button>
          )}
          <button ref={statusButton} className="btn ghost shift-status-toggle" aria-label={t('Shift status')} aria-expanded={statusOpen} aria-controls={statusId} title={t('Shift status')} onClick={() => setStatusOpen((open) => !open)}>
            <Icon name="list" size={19} />
          </button>
          {desktop && !game.practice && <AutosaveBadge />}
          <button className="btn ghost topbar-settings" onClick={() => { setStatusOpen(false); setDrawer('settings'); }} aria-label={t('Settings & game')} title={t('Settings & game')}>
            <Icon name="settings" size={19} />
          </button>
        </div>
      </div>
      <div ref={statusRef} id={statusId} className="topbar-status" role="region" aria-label={t('Shift status')} data-open={statusOpen}>
        <div className="prod" title={`Company productivity: how much work employees can get done right now (${lvl.label}). Blocked staff and overdue work lower productivity.`}>
          <XpBar
            variant="retro"
            value={p}
            label={t('Productivity').toLocaleUpperCase(language)}
            valueLabel={
              <span className={`tone-${lvl.tone}`}>
                {Math.round(p)}% {trend < -3 ? '▼' : trend > 3 ? '▲' : ''}
              </span>
            }
            fill={TONE_FILL[lvl.tone]}
            aria-label={`Company productivity ${Math.round(p)}%, ${lvl.label}`}
          />
        </div>
        <div className="xp-stat" title={`Rank: ${rank.name}. ${rank.next !== null ? `${(rank.next - s.score).toLocaleString()} more points to the next rank.` : 'Top rank reached.'} Fast, verified fixes earn the most points. Unfinished work slowly costs points.`}>
          <XpBar value={levelUp ? 100 : rank.pct} label={`LV${rank.level} ${rank.short}`} valueLabel={rank.next !== null ? `${s.score.toLocaleString()}/${rank.next.toLocaleString()}` : `${s.score.toLocaleString()} MAX`} levelUp={levelUp} aria-label={`Rank ${rank.name}, score ${s.score}`} />
        </div>
        <div className="stat topbar-budget" title="Earn a weekday allowance at 18:30. Resolved incidents and completed tasks add funds. Rank and manager satisfaction affect each payout.">
          <small>{t('Budget')}</small>
          <b style={{ color: s.budget < 500 ? 'var(--crit)' : 'var(--gold)' }}>{money(s.budget)}</b>
        </div>
        <button className="stat btn ghost topbar-manager" onClick={() => { setStatusOpen(false); setDrawer('manager'); }} title="Manager confidence falls when staff are blocked or work is overdue. At 0, your shift ends.">
          <small>{t('Manager')}</small>
          <b className={sat >= 50 ? 'tone-good' : sat >= 30 ? 'tone-warn' : 'tone-crit'}>
            {Math.round(sat)} {t(satLabel).toLocaleUpperCase(language)}
          </b>
        </button>
        {canSkip && (
          <button className="btn primary topbar-skip" onClick={() => { game.skipToMorning(); setStatusOpen(false); }} title={t('Skip to morning')} aria-label={t('Skip to morning')}>
            <Icon name="skip" size={16} /> <span>{t('Skip to morning')}</span>
          </button>
        )}
      </div>
    </header>
  );
}

/** True for a few seconds after the rank goes up. */
function useLevelUp(level: number): boolean {
  const prev = useRef(level);
  const [until, setUntil] = useState(0);
  useEffect(() => {
    if (level > prev.current) setUntil(Date.now() + LEVEL_UP_MS);
    if (level < prev.current) setUntil(0);
    prev.current = level;
  }, [level]);
  const [, rerender] = useState(0);
  useEffect(() => {
    if (!until) return;
    const t = window.setTimeout(() => rerender((n) => n + 1), Math.max(0, until - Date.now()) + 50);
    return () => window.clearTimeout(t);
  }, [until]);
  return Date.now() < until;
}

/** Shows desktop autosave status, including write failures. */
function AutosaveBadge() {
  const { game } = useUi();
  const [status, setStatus] = useState<'auto' | 'saved' | 'failed'>('auto');
  useEffect(() => {
    let t: number | undefined;
    const off = game.onSaved((ok) => {
      window.clearTimeout(t);
      setStatus(ok ? 'saved' : 'failed');
      if (ok) t = window.setTimeout(() => setStatus('auto'), 2200);
    });
    return () => {
      off();
      window.clearTimeout(t);
    };
  }, [game]);
  const last = game.lastSavedAt ? ` Last saved ${new Date(game.lastSavedAt).toLocaleTimeString()}.` : '';
  const label = status === 'failed' ? 'Save failed' : status === 'saved' ? 'Game saved' : 'Autosave on';
  const description = status === 'failed'
    ? `Autosave could not write to disk. The game will retry.${last}`
    : `Autosaves every ${AUTOSAVE_MS / 1000} seconds, after incidents and shifts, on return to the main menu, and on close.${last}`;
  return (
    <span className="autosave" data-status={status} title={description} role="status" aria-label={label}>
      <Icon name={status === 'failed' ? 'warning' : 'save'} size={18} />
      <span aria-hidden="true">{status === 'failed' ? 'SAVE FAILED' : status === 'saved' ? 'SAVED' : 'AUTO'}</span>
    </span>
  );
}
