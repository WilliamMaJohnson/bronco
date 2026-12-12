// Her trip's flights: route, times, gate and live status. Refreshes every 15 minutes on flight day.
// When one flight number has several legs (a connection), it shows the leg she's leaving from:
// the airport she's at (phone location), else the next leg that hasn't landed. She can switch legs.
import { useEffect, useState } from 'react';
import type { Trip } from '../db';
import { pretty } from '../dates';
import { clock, legHere, liveWindow, lookupFlight, prettyNumber, statusLabel, tripFlights, type Lookup } from '../flights';

export default function FlightStatus({ trip, compact = false }: { trip: Pick<Trip, 'flight' | 'start' | 'end' | 'destination'>; compact?: boolean }) {
  const flights = tripFlights(trip);
  // On Home while traveling, only the flight that's coming up next matters.
  const shown = compact ? flights.filter((f) => liveWindow(f.date)).slice(-1) : flights;
  if (!shown.length) return null;
  return (
    <>
      {shown.map((f) => (
        <FlightCard key={`${f.number}|${f.date}`} number={f.number} date={f.date} to={f.to} leg={flights.length > 1 ? f.leg : undefined} />
      ))}
    </>
  );
}

function FlightCard({ number, date, to, leg }: { number: string; date: string; to?: string; leg?: 'out' | 'back' }) {
  const [res, setRes] = useState<Lookup | null>(null);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<number | null>(null); // leg she tapped
  const [here, setHere] = useState<number | undefined>(); // leg leaving from where she is
  const live = liveWindow(date);

  const load = (force = false) => {
    setBusy(true);
    lookupFlight(number, date, force, to)
      .then(setRes)
      .catch(() => setRes((r) => ({ configured: r?.configured ?? true, flight: r?.flight ?? null, error: 'offline' })))
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    load();
    if (!live) return;
    const t = setInterval(() => document.visibilityState === "visible" && load(), 15 * 60_000);
    return () => clearInterval(t);
  }, [number, date, live]); // eslint-disable-line react-hooks/exhaustive-deps

  const legs = res?.flight?.legs ?? [];
  const legKey = legs.map((l) => `${l.from.iata}>${l.to.iata}`).join(',');
  // On flight day, find the leg departing from the airport she's at.
  useEffect(() => {
    if (!live || legs.length < 2) return;
    let on = true;
    legHere(legs).then((i) => on && setHere(i));
    return () => {
      on = false;
    };
  }, [live, legKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (res && !res.configured) return null; // no flight-data key on the server: keep the plain text only
  const next = res?.flight ? legs.findIndex((l) => l.from.iata === res.flight!.from.iata && l.from.scheduled === res.flight!.from.scheduled) : -1;
  const legIdx = picked ?? here ?? (next >= 0 ? next : 0);
  const f = legs.length > 1 ? { ...legs[legIdx], airline: res?.flight?.airline } : res?.flight;
  const title = `${leg === 'out' ? 'Outbound · ' : leg === 'back' ? 'Return · ' : ''}${prettyNumber(number)}${f?.airline ? ` · ${f.airline}` : ''}`;
  const st = f && live ? statusLabel(f) : null;

  return (
    <div className="flight-card">
      <div className="flight-head">
        <small className="eyebrow">{title}</small>
        {st && <span className={`pill ${st.tone === 'good' ? '' : st.tone}`}>{st.text}</span>}
      </div>
      {legs.length > 1 && (
        <div className="chips leg-chips" role="group" aria-label="Legs of this flight">
          {legs.map((l, i) => (
            <button key={i} className={`chip ${i === legIdx ? 'accent' : ''}`} aria-pressed={i === legIdx} onClick={() => setPicked(i)}>
              {l.from.iata} → {l.to.iata}
            </button>
          ))}
          <small className="muted">{picked !== null ? 'Your pick' : here !== undefined ? 'From where you are' : 'Your next leg'}</small>
        </div>
      )}
      {!res && <small className="muted">Looking up {prettyNumber(number)}…</small>}
      {res && !f && <small className="muted">{res.error === 'passcode' ? 'Enter the app passcode in Settings to see flight info.' : res.error === 'locked' ? 'Too many wrong passcodes. Try again in an hour.' : res.error ? 'Flight info isn’t available right now.' : live ? `No live info for ${prettyNumber(number)} yet. Bronco checks again every 15 minutes; if it never shows, check the flight number.` : `Details for ${prettyNumber(number)} (route, times, gate) show up the day before the flight.`}</small>}
      {f && (
        <>
          <div className="flight-route">
            <FlightEndView code={f.from.iata} city={f.from.city} sched={f.from.scheduled} exp={live ? f.from.expected : undefined} />
            <span className="muted" aria-hidden>
              →
            </span>
            <FlightEndView code={f.to.iata} city={f.to.city} sched={f.to.scheduled} exp={live ? f.to.expected : undefined} />
          </div>
          {live && (f.from.terminal || f.from.gate || f.to.baggage || f.to.gate) && (
            <small className="muted block">
              {[
                f.from.terminal && `Terminal ${f.from.terminal}`,
                f.from.gate && `Gate ${f.from.gate}`,
                f.to.gate && `Arrives at gate ${f.to.gate}`,
                f.to.baggage && `Bags: carousel ${f.to.baggage}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
          )}
          <small className="muted block">
            {pretty(date, { weekday: 'short', month: 'short', day: 'numeric' })}
            {!live && ' · Live status starts the day before'}
            {live && (
              <>
                {' · '}
                <button className="link small" disabled={busy} onClick={() => load(true)}>
                  {busy ? 'Checking…' : 'Refresh'}
                </button>
              </>
            )}
          </small>
        </>
      )}
    </div>
  );
}

function FlightEndView({ code, city, sched, exp }: { code?: string; city?: string; sched?: string; exp?: string }) {
  const changed = exp && sched && exp !== sched;
  return (
    <span className="flight-end">
      <b>{code ?? '—'}</b>
      {city && <small className="muted block">{city}</small>}
      {sched && (
        <small className="block">
          {changed ? (
            <>
              <s className="muted">{clock(sched)}</s> {clock(exp)}
            </>
          ) : (
            clock(sched)
          )}
        </small>
      )}
    </span>
  );
}
