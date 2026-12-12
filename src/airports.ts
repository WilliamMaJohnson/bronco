// City names for common airport codes (shared by the phone and api/flight.ts).
export const AIRPORTS: Record<string, string> = {
  ATL: 'Atlanta', AUS: 'Austin', BNA: 'Nashville', BOS: 'Boston', BWI: 'Baltimore', CLT: 'Charlotte', CVG: 'Cincinnati', DAL: 'Dallas', DCA: 'Washington',
  DEN: 'Denver', DFW: 'Dallas', DTW: 'Detroit', EWR: 'Newark', FLL: 'Fort Lauderdale', HNL: 'Honolulu', HOU: 'Houston', IAD: 'Washington', IAH: 'Houston',
  IND: 'Indianapolis', JFK: 'New York', LAS: 'Las Vegas', LAX: 'Los Angeles', LGA: 'New York', MCI: 'Kansas City', MCO: 'Orlando', MDW: 'Chicago',
  MIA: 'Miami', MSP: 'Minneapolis', MSY: 'New Orleans', OAK: 'Oakland', ORD: 'Chicago', PDX: 'Portland', PHL: 'Philadelphia', PHX: 'Phoenix',
  PIT: 'Pittsburgh', RDU: 'Raleigh', SAN: 'San Diego', SAT: 'San Antonio', SDF: 'Louisville', SEA: 'Seattle', SFO: 'San Francisco', SJC: 'San Jose',
  SLC: 'Salt Lake City', SMF: 'Sacramento', STL: 'St. Louis', TPA: 'Tampa', CUN: 'Cancún', LHR: 'London', CDG: 'Paris', YYZ: 'Toronto', MEX: 'Mexico City',
  SJU: 'San Juan', OGG: 'Maui', ANC: 'Anchorage', BUR: 'Burbank', SNA: 'Orange County', RSW: 'Fort Myers', PBI: 'West Palm Beach', JAX: 'Jacksonville',
  CLE: 'Cleveland', CMH: 'Columbus', MKE: 'Milwaukee', OKC: 'Oklahoma City', OMA: 'Omaha', ABQ: 'Albuquerque', BOI: 'Boise', ELP: 'El Paso', TUS: 'Tucson',
  CHS: 'Charleston', SAV: 'Savannah', MEM: 'Memphis', RIC: 'Richmond', ORF: 'Norfolk', LIT: 'Little Rock', BHM: 'Birmingham', LEX: 'Lexington',
};

/** "ORD" -> "Chicago", or undefined for airports not listed. */
export const airportCity = (code?: string) => (code ? AIRPORTS[code.toUpperCase()] : undefined);
