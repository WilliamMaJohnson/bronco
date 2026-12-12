import Dexie, { type EntityTable } from 'dexie';
import { today } from './dates';

export type Repeat = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly';
export type Unit = 'day' | 'week' | 'month' | 'year';

export interface CalEvent {
  id?: number;
  title: string;
  date: string; // YYYY-MM-DD (first occurrence)
  time?: string; // HH:MM
  notes?: string;
  location?: string; // from Apple Calendar (flights put the airport here)
  repeat: Repeat;
  endDate?: string; // multi-day events
  endTime?: string;
  // Apple Calendar sync
  source?: "apple";
  uid?: string;
  href?: string;
  etag?: string;
  calUrl?: string;
  calName?: string;
  color?: string;
  readOnly?: boolean; // part of a repeating Apple series: edit in the Calendar app
  tripId?: number; // set on trip entries shown in the calendar (never stored)
  taskId?: number; // set on repeating chores shown in the calendar (never stored)
  every?: number; // with unit: repeats every N days/weeks/months/years (chores only)
  unit?: Unit;
  raw?: string; // original iCalendar text, so edits keep alarms etc.
  localOnly?: boolean; // she chose "This phone only": never upload to Apple Calendar
  alert?: number; // minutes before the start to notify her (0 = at the start); unset = 1 hour before
  // Timed relative to another event ("be at school 30 minutes before the doctor"); moves with it.
  // ref is "uid:<Apple uid>" or "id:<local id>"; offset in minutes from that event's start or end.
  anchor?: { ref: string; offset: number; edge: 'start' | 'end'; title: string };
}

export interface HouseTask {
  id?: number;
  title: string;
  category: string;
  every: number;
  unit: Unit;
  nextDue: string;
  time?: string; // HH:MM, for appointments like the dentist
  lastDone?: string;
  prevDue?: string; // lets "mark done" be undone the same day
  prevLastDone?: string;
}

export interface GroceryItem {
  id?: number;
  name: string;
  category: string;
  onList: boolean;
  checked: boolean;
  staple: boolean;
  timesBought: number;
  lastBought?: string;
  wfmAsin?: string; // Amazon product ID of the Whole Foods product she buys (from an order export)
  buyDates?: string[]; // purchase days (from imported order history and "Finish shopping"), for reorder timing
  stores?: Record<string, number>; // store id → times bought there (see stores.ts)
  storeIds?: Record<string, string>; // store id → that store's product ID, from an order export
  store?: string; // where she chose to order it, overriding her history
}

export interface TripGeo {
  key: string; // destination|hotel|hotelAddress these pins were looked up for
  dest?: { lat: number; lng: number; label: string };
  hotel?: { lat: number; lng: number; label: string };
}

export interface Trip {
  id?: number;
  destination: string;
  start: string;
  end: string;
  flight?: string;
  hotel?: string;
  hotelAddress?: string;
  car?: string;
  notes?: string;
  geo?: TripGeo; // cached map pins (not indexed, so no schema change)
}

export interface TripItem {
  id?: number;
  tripId: number;
  kind: 'pack' | 'todo' | 'return'; // return = things to do before heading home
  text: string;
  done: boolean;
}

export interface Clothing {
  id?: number;
  category: string;
  name?: string;
  color?: string;
  occasions: string[];
  photo: Blob;
  added: string;
}

export const db = new Dexie('life-dashboard') as Dexie & {
  events: EntityTable<CalEvent, 'id'>;
  tasks: EntityTable<HouseTask, 'id'>;
  grocery: EntityTable<GroceryItem, 'id'>;
  trips: EntityTable<Trip, 'id'>;
  tripItems: EntityTable<TripItem, 'id'>;
  clothes: EntityTable<Clothing, 'id'>;
};

db.version(1).stores({
  events: '++id, date',
  tasks: '++id, nextDue',
  grocery: '++id, &name',
  trips: '++id, start',
  tripItems: '++id, tripId',
  clothes: '++id, category',
});

/** Starter "before you come home" checklist, added to every new trip. */
export const DEFAULT_RETURN = ['Check in for return flight (24h before)', 'Arrange ride home from the airport', 'Pack chargers and toiletries', 'Return rental car (refuel first)', 'Check out of hotel'];

// v2: trips get a return checklist. Add it to trips that haven't ended yet.
db.version(2)
  .stores({})
  .upgrade(async (tx) => {
    const trips = await tx.table('trips').toArray();
    for (const t of trips as Trip[]) {
      if (t.end < today()) continue;
      await tx.table('tripItems').bulkAdd(DEFAULT_RETURN.map((text) => ({ tripId: t.id, kind: 'return', text, done: false })));
    }
  });

// v3: items get the store they were bought at. Every order history imported so far came from Whole Foods.
db.version(3)
  .stores({})
  .upgrade(async (tx) => {
    await tx
      .table('grocery')
      .toCollection()
      .modify((g: GroceryItem) => {
        if (g.timesBought > 0 && !g.stores) g.stores = { wholefoods: g.timesBought };
        if (g.wfmAsin && !g.storeIds) g.storeIds = { wholefoods: g.wfmAsin };
      });
  });

export const TABLES = ['events', 'tasks', 'grocery', 'trips', 'tripItems', 'clothes'] as const;
