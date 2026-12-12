// Home-screen card shown while she's traveling: map with destination and hotel, weather, and trip details.
import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { Trip, TripGeo } from '../db';
import { daysBetween, pretty, today } from '../dates';
import { Icon } from '../ui';
import { directionsLink, hotelQuery, locateTrip, mapsLink, tripWeather, type TripWeather } from '../tripMap';
import FlightStatus from './FlightStatus';

export default function TripNow({ trip, onOpen }: { trip: Trip; onOpen: () => void }) {
  const [geo, setGeo] = useState<TripGeo | undefined>(trip.geo);
  const [geoState, setGeoState] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [wx, setWx] = useState<TripWeather | null>(null);
  const [wxFailed, setWxFailed] = useState(false);

  const day = daysBetween(trip.start, today()) + 1;
  const len = daysBetween(trip.start, trip.end) + 1;
  const hotelName = hotelQuery({ ...trip, hotelAddress: undefined }) || 'Hotel';
  const hotelSearch = [trip.hotelAddress || hotelQuery(trip), trip.destination].filter(Boolean).join(', ');

  // Look up pins (cached on the trip after the first time).
  useEffect(() => {
    let alive = true;
    setGeoState('loading');
    locateTrip(trip)
      .then((g) => alive && (setGeo(g), setGeoState(g.dest || g.hotel ? 'idle' : 'failed')))
      .catch(() => alive && setGeoState('failed'));
    return () => {
      alive = false;
    };
    // Re-run only when the places themselves change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip.id, trip.destination, trip.hotel, trip.hotelAddress]);

  // Weather for wherever she's staying.
  const wxPoint = geo?.hotel ?? geo?.dest;
  useEffect(() => {
    if (!wxPoint) return;
    let alive = true;
    setWxFailed(false);
    tripWeather(wxPoint, trip)
      .then((w) => alive && setWx(w))
      .catch(() => alive && setWxFailed(true));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wxPoint?.lat, wxPoint?.lng, trip.start, trip.end]);

  return (
    <section className="card trip-now sec-travel">
      <div className="trip-now-head">
        <div className="grow">
          <small className="eyebrow">
            {day === 1 ? 'Traveling · first day' : day === len ? 'Traveling · last day' : `Traveling · day ${day} of ${len}`}
          </small>
          <h2>{trip.destination}</h2>
          <small className="muted">
            {pretty(trip.start)} – {pretty(trip.end)}
          </small>
        </div>
        <button className="link small" onClick={onOpen}>
          Trip details
        </button>
      </div>

      <TripMapView geo={geo} hotelName={hotelName} destination={trip.destination} state={geoState} />

      <div className="trip-now-wx">
        {wx?.now && (
          <div className="wx-now">
            <b>{wx.now.temp}°</b>
            <span className="muted">{wx.now.sky}</span>
          </div>
        )}
        {wx && wx.days.length > 0 && (
          <ul className="wx-days">
            {wx.days.map((d) => (
              <li key={d.date}>
                <small className="muted">{d.date === today() ? 'Today' : pretty(d.date, { weekday: 'short' })}</small>
                <b>
                  {d.hi}° <span className="muted">{d.lo}°</span>
                </b>
                <small className={d.rain >= 50 ? 'rainy' : 'muted'}>{d.rain}% rain</small>
              </li>
            ))}
          </ul>
        )}
        {!wx && !wxFailed && wxPoint && <small className="muted">Loading weather…</small>}
        {wxFailed && <small className="muted">Weather isn't available right now. Check your connection.</small>}
      </div>

      <div className="trip-now-details">
        {(trip.hotel || trip.hotelAddress) && (
          <div className="detail">
            <small className="eyebrow">Hotel</small>
            <p>{trip.hotel || trip.hotelAddress}</p>
            {trip.hotel && trip.hotelAddress && <small className="muted block">{trip.hotelAddress}</small>}
            <span className="trip-links">
              <a href={directionsLink(hotelSearch)} target="_blank" rel="noopener">
                Directions
              </a>
              <a href={mapsLink(hotelSearch)} target="_blank" rel="noopener">
                Open in Maps
              </a>
            </span>
          </div>
        )}
        {trip.flight && (
          <div className="detail">
            <small className="eyebrow">Flight</small>
            <p>{trip.flight}</p>
            <FlightStatus trip={trip} compact />
          </div>
        )}
        {trip.car && (
          <div className="detail">
            <small className="eyebrow">Rental car</small>
            <p>{trip.car}</p>
          </div>
        )}
        {!trip.hotel && !trip.hotelAddress && (
          <button className="link small" onClick={onOpen}>
            <Icon name="plus" size={16} /> Add your hotel to see it on the map
          </button>
        )}
      </div>
    </section>
  );
}

function TripMapView({ geo, hotelName, destination, state }: { geo?: TripGeo; hotelName: string; destination: string; state: 'idle' | 'loading' | 'failed' }) {
  const el = useRef<HTMLDivElement>(null);
  const pins = [
    geo?.hotel && { ...geo.hotel, name: hotelName, kind: 'hotel' },
    geo?.dest && { ...geo.dest, name: destination, kind: 'dest' },
  ].filter((p): p is { lat: number; lng: number; label: string; name: string; kind: string } => !!p);
  const sig = pins.map((p) => `${p.kind}${p.lat},${p.lng}`).join(';');

  useEffect(() => {
    if (!el.current || !pins.length) return;
    const map = L.map(el.current, { zoomControl: false, attributionControl: true, scrollWheelZoom: false });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap',
    }).addTo(map);
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    for (const p of pins) {
      L.marker([p.lat, p.lng], {
        icon: L.divIcon({ className: `map-pin pin-${p.kind}`, html: '<span></span>', iconSize: [22, 22], iconAnchor: [11, 11] }),
        title: p.name,
      })
        .addTo(map)
        .bindTooltip(p.name, { direction: 'top', offset: [0, -10], permanent: p.kind === 'hotel' || pins.length === 1 });
    }
    // Hotel is the useful zoom level; with only a city, show the city.
    const hotel = pins.find((p) => p.kind === 'hotel');
    if (hotel) map.setView([hotel.lat, hotel.lng], 14);
    else map.setView([pins[0].lat, pins[0].lng], 11);
    // The card can lay out after mount; recheck size once.
    const t = setTimeout(() => map.invalidateSize(), 150);
    return () => {
      clearTimeout(t);
      map.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);

  if (!pins.length)
    return (
      <div className="trip-map empty-map">
        <small className="muted">{state === 'loading' ? 'Finding it on the map…' : "Couldn't find this place on the map. Check the destination or hotel address."}</small>
      </div>
    );
  return (
    <div className="trip-map-wrap">
      <div className="trip-map" ref={el} />
      <div className="map-legend">
        {geo?.hotel && (
          <span>
            <i className="pin-hotel" /> Hotel
          </span>
        )}
        {geo?.dest && (
          <span>
            <i className="pin-dest" /> {geo.hotel ? 'City center' : destination}
          </span>
        )}
      </div>
    </div>
  );
}
