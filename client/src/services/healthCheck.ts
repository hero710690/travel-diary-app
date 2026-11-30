import apiClient from './api';
import { API_CONFIG } from '../config/api';
import { ItineraryItem } from '../types';

export type HealthSeverity = 'error' | 'warning' | 'info';
export type HealthActionKind = 'shift_time' | 'shift_following' | 'set_duration' | 'move_day' | 'reorder';

export interface HealthCheckAction {
  label: string;
  kind: HealthActionKind;
  payload: Record<string, any>;
  primary: boolean;
}

export interface HealthCheckIssue {
  id: string;
  type: string;
  severity: HealthSeverity;
  item_ids: string[];
  badge: string;
  title: string;
  description: string;
  sources: string[];
  actions: HealthCheckAction[];
}

export interface TravelSegment {
  from_item_id: string;
  to_item_id: string;
  minutes: number;
  mode: 'walk' | 'transit' | 'drive' | string;
  estimated: boolean;
  gap_minutes: number;
}

export interface HealthCheckResult {
  day: number;
  date: string | null;
  weekday: string | null;
  issues: HealthCheckIssue[];
  travel: TravelSegment[];
  unchecked_item_ids: string[];
  ai_used: boolean;
}

// The check makes several Google API calls plus one Gemini call; allow more than the default 10s.
const HEALTH_CHECK_TIMEOUT_MS = 60000;

const toMinutes = (time?: string): number | null => {
  const match = /^(\d{1,2}):(\d{2})/.exec(time || '');
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

const toHHMM = (minutes: number): string => {
  const clamped = Math.max(0, Math.min(minutes, 23 * 60 + 59));
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`;
};

/** Parse a travel duration such as "2h 30m", "13h", "45m", "1h05" or "2:30" into minutes. */
export const parseDurationText = (text?: string): number | null => {
  const value = (text || '').trim().toLowerCase();
  const clock = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  const hours = /(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours|小時)/.exec(value);
  const minutes = /(\d+)\s*(?:m|min|mins|minute|minutes|分)(?![a-z])/.exec(value)
    || (hours ? /h\s*(\d{1,2})$/.exec(value) : null);
  if (!hours && !minutes) return null;
  return Math.round((hours ? Number(hours[1]) * 60 : 0) + (minutes ? Number(minutes[1]) : 0));
};

/**
 * Time window an item occupies on its day, in minutes from midnight.
 *
 * Flight/bus/train items store the ARRIVAL time (local time at the destination) in `time`, and their departure
 * time is in the departure city's timezone. So the window ends at arrival and starts at arrival minus the elapsed
 * travel duration, which does not depend on timezones. Departures on an earlier day start the window at 00:00.
 */
export const itemTimeWindow = (item: ItineraryItem): { start: number; end: number } | null => {
  const info = item.flightInfo || item.busInfo || item.trainInfo;
  if (info && ['flight', 'bus', 'train'].includes(item.type)) {
    const arrival = toMinutes(item.type === 'flight' && info.arrival?.time ? info.arrival.time : item.time);
    if (arrival === null) return null;
    let elapsed = parseDurationText(info.duration);
    if (elapsed === null) {
      const departure = toMinutes(info.departure?.time);
      if (info.departure?.date && info.arrival?.date && info.departure.date < info.arrival.date) {
        elapsed = arrival; // left on a previous day
      } else if (departure !== null && departure <= arrival) {
        elapsed = arrival - departure; // same day; may be off by the timezone difference
      } else {
        elapsed = 0;
      }
    }
    return { start: Math.max(0, arrival - elapsed), end: arrival };
  }
  const start = toMinutes(item.time);
  if (start === null) return null;
  const duration = typeof item.duration === 'number' ? Math.min(Math.max(item.duration, 0), 1440) : 60;
  return { start, end: start + duration };
};

const toRequestItem = (item: ItineraryItem) => {
  const coords = item.location?.coordinates || item.place?.coordinates;
  const hasCoords = coords && typeof coords.lat === 'number' && typeof coords.lng === 'number';
  const window = itemTimeWindow(item);
  return {
    id: item.id,
    title: item.title || item.place?.name || 'Activity',
    time: window ? toHHMM(window.start) : item.time || '',
    duration: window ? Math.min(window.end - window.start, 1440) : 60,
    type: item.type || 'activity',
    place_id: item.place?.place_id || item.place?.placeId || null,
    lat: hasCoords ? coords!.lat : null,
    lng: hasCoords ? coords!.lng : null,
  };
};

export const healthCheckService = {
  checkDay: async (tripId: string, day: number, items: ItineraryItem[]): Promise<HealthCheckResult> => {
    const response = await apiClient.post<HealthCheckResult>(
      `${API_CONFIG.BASE_URL}${API_CONFIG.API_V1}/trips/${tripId}/ai/health-check`,
      { day, items: items.map(toRequestItem), language: 'zh-TW' },
      { timeout: HEALTH_CHECK_TIMEOUT_MS }
    );
    return response.data;
  },
};

const isHHMM = (value: unknown): value is string => typeof value === 'string' && /^\d{2}:\d{2}$/.test(value);

/** Apply a health check action to the local itinerary. Returns a new array; invalid payloads change nothing. */
export const applyHealthAction = (items: ItineraryItem[], action: HealthCheckAction): ItineraryItem[] => {
  const p = action.payload || {};
  switch (action.kind) {
    case 'shift_time':
      return isHHMM(p.time) ? items.map((i) => (i.id === p.item_id ? { ...i, time: p.time } : i)) : items;
    case 'shift_following': {
      const ids = new Set<string>(Array.isArray(p.item_ids) ? p.item_ids : []);
      const delta = Number(p.delta_minutes);
      if (!Number.isFinite(delta)) return items;
      return items.map((i) => {
        const start = ids.has(i.id) ? toMinutes(i.time) : null;
        return start === null ? i : { ...i, time: toHHMM(start + delta) };
      });
    }
    case 'set_duration': {
      const duration = Math.max(15, Math.min(1440, Math.round(Number(p.duration))));
      return Number.isFinite(duration) ? items.map((i) => (i.id === p.item_id ? { ...i, duration } : i)) : items;
    }
    case 'move_day': {
      const day = Number(p.day);
      return Number.isInteger(day) && day > 0 ? items.map((i) => (i.id === p.item_id ? { ...i, day } : i)) : items;
    }
    case 'reorder': {
      const times = (p.times || {}) as Record<string, unknown>;
      return items.map((i) => (isHHMM(times[i.id]) ? { ...i, time: times[i.id] as string } : i));
    }
    default:
      return items;
  }
};

/** Fingerprint of a day's schedule, used to tell whether a health check result is out of date. */
export const daySignature = (items: ItineraryItem[], day: number): string =>
  JSON.stringify(
    items
      .filter((i) => i.day === day)
      .map((i) => [i.id, i.time, i.duration])
      .sort()
  );

export const SEVERITY_STYLES: Record<HealthSeverity, { label: string; card: string; text: string; badge: string }> = {
  error: { label: '需處理', card: 'border-red-200 bg-red-50', text: 'text-red-700', badge: 'border-red-200 bg-red-50 text-red-700' },
  warning: { label: '建議調整', card: 'border-amber-200 bg-amber-50', text: 'text-amber-700', badge: 'border-amber-200 bg-amber-50 text-amber-700' },
  info: { label: '提醒', card: 'border-blue-200 bg-blue-50', text: 'text-blue-700', badge: 'border-blue-200 bg-blue-50 text-blue-700' },
};

export const TRAVEL_MODE_LABELS: Record<string, string> = {
  walk: '步行',
  transit: '大眾運輸',
  drive: '開車',
};
