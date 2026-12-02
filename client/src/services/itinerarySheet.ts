import apiClient from './api';
import { API_CONFIG } from '../config/api';
import { parseDurationText } from '../utils/dateUtils';

export type SheetItemKind = 'activity' | 'flight' | 'bus' | 'train' | 'hotel';

export interface SheetTransport {
  label: string;          // e.g. "BR 87" / "Flixbus N1"
  from: string;
  to: string;
  departTime?: string;
  arriveTime?: string;
  departDate?: string;
  arriveDate?: string;
  duration?: string;      // free text as entered, e.g. "2h 30m"
  reference?: string;
}

export interface SheetItem {
  key: string;
  kind: SheetItemKind;
  time: string;           // "HH:MM" (arrival time for transport)
  endTime?: string;
  durationText?: string;  // "停留 1 小時 30 分"
  title: string;
  address?: string;
  notes?: string;
  placeId?: string;
  mapsUrl?: string;
  transport?: SheetTransport;
}

export interface SheetDay {
  dayNumber: number;
  date: Date | null;
  items: SheetItem[];     // activities and transport, in time order
  hotels: SheetItem[];    // where to stay that night
  notes?: string;
}

export interface SheetPhoto {
  url: string;
  attribution?: string | null;
}

const PLACE_ID_RE = /^[A-Za-z0-9_-]{20,}$/;
const FAKE_PREFIXES = ['bus_', 'train_', 'hotel_', 'place_', 'flight_'];

const toMinutes = (time?: string): number | null => {
  const m = /^(\d{1,2}):(\d{2})/.exec(time || '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

const toHHMM = (minutes: number): string => {
  const m = Math.max(0, Math.min(minutes, 23 * 60 + 59));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

export const formatStay = (minutes: number): string => {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m} 分鐘`;
  return m ? `${h} 小時 ${m} 分` : `${h} 小時`;
};

/** Parse "YYYY-MM-DD" (or an ISO string) as a local calendar date. */
const parseDay = (value?: string): Date | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};

const realPlaceId = (pid?: string): string | undefined =>
  pid && PLACE_ID_RE.test(pid) && !FAKE_PREFIXES.some((p) => pid.startsWith(p)) ? pid : undefined;

const mapsUrl = (title: string, address?: string, placeId?: string): string => {
  const query = encodeURIComponent([title, address].filter(Boolean).join(' '));
  return `https://www.google.com/maps/search/?api=1&query=${query}${placeId ? `&query_place_id=${placeId}` : ''}`;
};

const transportOf = (raw: any): { kind: SheetItemKind; transport: SheetTransport } | null => {
  if (raw.flightInfo) {
    const f = raw.flightInfo;
    return {
      kind: 'flight',
      transport: {
        label: [f.airline, f.flightNumber].filter(Boolean).join(' '),
        from: f.departure?.airportCode || f.departure?.airport || '',
        to: f.arrival?.airportCode || f.arrival?.airport || '',
        departTime: f.departure?.time, arriveTime: f.arrival?.time,
        departDate: f.departure?.date, arriveDate: f.arrival?.date,
        duration: f.duration, reference: f.bookingReference,
      },
    };
  }
  const info = raw.busInfo || raw.trainInfo;
  if (info) {
    return {
      kind: raw.busInfo ? 'bus' : 'train',
      transport: {
        label: [info.company, info.busNumber || info.trainNumber].filter(Boolean).join(' '),
        from: [info.departure?.city, info.departure?.station].filter(Boolean).join(' '),
        to: [info.arrival?.city, info.arrival?.station].filter(Boolean).join(' '),
        departTime: info.departure?.time, arriveTime: info.arrival?.time,
        departDate: info.departure?.date, arriveDate: info.arrival?.date,
        duration: info.duration, reference: info.bookingReference,
      },
    };
  }
  return null;
};

/** Turn a shared trip (raw backend itinerary) into one section per trip day, items in time order. */
export const buildSheetDays = (trip: any): SheetDay[] => {
  const start = parseDay(trip?.start_date);
  const end = parseDay(trip?.end_date);
  const totalDays = start && end ? Math.max(1, Math.round((end.getTime() - start.getTime()) / 86400000) + 1) : Math.max(1, trip?.duration || 1);

  const days: SheetDay[] = Array.from({ length: totalDays }, (_, i) => ({
    dayNumber: i + 1,
    date: start ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + i) : null,
    items: [],
    hotels: [],
    notes: (trip?.dayNotes || []).find((d: any) => d.day === i + 1)?.notes || undefined,
  }));

  const hotelDays: Array<{ day: number; name: string }> = [];
  const hotelNames = new Map<string, string>();
  (trip?.itinerary || []).forEach((raw: any, index: number) => {
    if (!raw) return;
    let dayNumber = typeof raw.day === 'number' && raw.day > 0 ? raw.day : 1;
    if (!(typeof raw.day === 'number' && raw.day > 0) && start && raw.date) {
      const d = parseDay(raw.date);
      if (d) dayNumber = Math.max(1, Math.round((d.getTime() - start.getTime()) / 86400000) + 1);
    }
    const day = days[dayNumber - 1];
    if (!day) return;

    const place = raw.place || {};
    const title = raw.custom_title || raw.title || place.name || raw.hotelInfo?.name || 'Activity';
    const time = raw.start_time || raw.time || '';
    const placeId = realPlaceId(place.place_id);
    const address = raw.hotelInfo?.address || place.address || place.formatted_address || undefined;
    const base = { key: `${dayNumber}-${index}`, time, title, address, placeId, notes: raw.notes || undefined };

    if (raw.hotelInfo || raw.type === 'accommodation') {
      const name = raw.hotelInfo?.name || title;
      if (!day.hotels.some((h) => h.title === title)) {
        day.hotels.push({ ...base, kind: 'hotel', mapsUrl: mapsUrl(title, address, placeId) });
        hotelNames.set(base.key, name);
      }
      hotelDays.push({ day: dayNumber, name });
      return;
    }

    const transport = transportOf(raw);
    if (transport) {
      day.items.push({ ...base, kind: transport.kind, transport: transport.transport, address: undefined });
      return;
    }

    const duration = typeof raw.estimated_duration === 'number' ? raw.estimated_duration : parseDurationText(raw.estimated_duration);
    const startMin = toMinutes(time);
    day.items.push({
      ...base,
      kind: 'activity',
      endTime: startMin !== null && duration ? toHHMM(startMin + duration) : undefined,
      durationText: duration ? `停留 ${formatStay(duration)}` : undefined,
      mapsUrl: mapsUrl(title, address, placeId),
    });
  });

  // A hotel is tonight's when it shows up again on a later day, or it's the check-in day.
  // The same hotel on its last day, after earlier nights there, is the check-out.
  days.forEach((day) => {
    day.hotels = day.hotels.filter((h) => {
      const name = hotelNames.get(h.key) || h.title;
      return hotelDays.some((o) => o.name === name && o.day > day.dayNumber)
        || !hotelDays.some((o) => o.name === name && o.day < day.dayNumber);
    });
  });

  days.forEach((day) => day.items.sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99')));
  return days;
};

export const formatSheetDate = (date: Date | null): string => {
  if (!date) return '';
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  return `${date.getMonth() + 1}/${date.getDate()}（${weekdays[date.getDay()]}）`;
};

/** Short fingerprint of the places on the sheet; it changes when places are added or replaced, so cached photo lists don't go stale. */
export const photosVersion = (days: SheetDay[]): string => {
  const ids = Array.from(new Set(days.flatMap((d) => d.items.map((i) => i.placeId).filter(Boolean) as string[]))).sort();
  let hash = 0;
  for (const ch of ids.join(',')) hash = (Math.imul(hash, 31) + ch.charCodeAt(0)) | 0;
  return (hash >>> 0).toString(36);
};

export const sheetUrl = (token: string, password?: string): string =>
  `${window.location.origin}/shared/${token}/sheet${password ? `?password=${encodeURIComponent(password)}` : ''}`;

export const itinerarySheetService = {
  /** One Google photo per place in the shared trip ({place_id: photo}); empty on failure. */
  getPhotos: async (token: string, password?: string, version?: string): Promise<Record<string, SheetPhoto>> => {
    try {
      const response = await apiClient.get<{ photos: Record<string, SheetPhoto> }>(
        `${API_CONFIG.BASE_URL}${API_CONFIG.API_V1}/shared/${token}/photos`,
        { timeout: 30000, params: { ...(password ? { password } : {}), ...(version ? { v: version } : {}) } }
      );
      return response.data.photos || {};
    } catch {
      return {};
    }
  },
};
