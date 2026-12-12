// Shared by api/flight.ts (server) and src/flights.ts (phone).
export interface FlightEnd {
  iata?: string;
  airport?: string;
  city?: string;
  terminal?: string;
  gate?: string;
  baggage?: string;
  scheduled?: string; // "YYYY-MM-DD HH:MM", local time at that airport
  expected?: string; // latest estimate or actual time, same format
}
export interface FlightInfo {
  number: string;
  airline?: string;
  date: string;
  status: 'scheduled' | 'boarding' | 'departed' | 'landed' | 'delayed' | 'canceled' | 'diverted' | 'unknown';
  delayMin?: number;
  from: FlightEnd;
  to: FlightEnd;
  legs?: FlightInfo[]; // every leg flown under this number that day, in order (only when more than one)
}
