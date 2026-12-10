import { useState } from 'react';
import { fmtClock } from '../core/time';
import { IMPACT, TEAMS, type Impact, type Team } from '../incidents/response';
import type { ActionResult } from '../sim/game';
import type { Incident } from '../sim/types';
import { useUi } from './ctx';

export function IncidentResponse({ incident, onResult }: { incident: Incident; onResult: (result: ActionResult) => void }) {
  const { game, openManual } = useUi();
  const [team, setTeam] = useState<Team | ''>('');
  const report = incident.response;
  const probes = game.ticketProbes(incident);
  return (
    <details className="incident-response">
      <summary>Incident response and probes</summary>
      <p className="muted">Earn up to 100 extra points for impact, evidence, escalation, and verified recovery.</p>
      <label className="field">
        Who is affected?
        <select value={report?.impact ?? ''} onChange={(event) => game.recordImpact(incident.id, event.target.value as Impact)}>
          <option value="" disabled>Select the affected group</option>
          {Object.entries(IMPACT).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <div className="row wrap">
        {probes.map((probe, index) => (
          <button type="button" className="btn small" key={probe.label} onClick={() => onResult(game.runTicketProbe(incident.id, index))}>{probe.label}</button>
        ))}
      </div>
      {!!report?.evidence.length && (
        <ol className="probe-results" aria-label="Saved evidence">
          {report.evidence.slice(-5).map((entry, index) => (
            <li key={index}><span className="mono dim">{fmtClock(entry.t)} </span><b>{entry.ok ? 'Pass' : 'Fail'}</b> {entry.detail}</li>
          ))}
        </ol>
      )}
      <label className="field">
        Evidence notes <span className="dim">(optional)</span>
        <textarea rows={2} maxLength={300} value={report?.notes ?? ''} onChange={(event) => game.recordTicketNotes(incident.id, event.target.value)} placeholder="Record the symptom, test result, or affected service." />
      </label>
      {report?.team
        ? <p className="muted">Assigned to {TEAMS[report.team]}.{report.handoff && ` ${report.handoff.observations} observations attached at ${fmtClock(report.handoff.t)}.`}</p>
        : <div className="row wrap">
            <label className="field">
              Escalation team
              <select value={team} onChange={(event) => setTeam(event.target.value as Team)}>
                <option value="">Choose a team</option>
                {Object.entries(TEAMS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <button type="button" className="btn small" disabled={!team} onClick={() => team && onResult(game.escalateTicket(incident.id, team))}>Record handoff</button>
          </div>}
      <button type="button" className="linkish" onClick={() => openManual('noc-ticket-workflow')}>Open the incident response runbook</button>
    </details>
  );
}
