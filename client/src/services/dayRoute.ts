import apiClient from './api';
import { API_CONFIG } from '../config/api';
import { ItineraryItem } from '../types';
import { toRequestItem } from './healthCheck';

export interface RoutePoint {
  id: string;
  title: string;
  lat: number;
  lng: number;
}

export interface RouteStop {
  item_id: string;
  title: string;
  time: string;
  end: string;
  locked: boolean;
  lat?: number | null;
  lng?: number | null;
  note?: string | null;
}

export interface RouteLeg {
  from_id: string;
  to_id: string;
  minutes: number;
  mode: 'walk' | 'transit' | 'drive' | string;
  estimated: boolean;
  polyline?: string | null;
}

export interface RoutePlan {
  stops: RouteStop[];
  legs: RouteLeg[];
  travel_minutes: number;
  wait_minutes: number;
  ends_at?: string | null;
  problems: string[];
}

export interface DayRouteResult {
  day: number;
  date?: string | null;
  weekday?: string | null;
  start_point?: RoutePoint | null;
  end_point?: RoutePoint | null;
  current: RoutePlan;
  suggested?: RoutePlan | null;
  times: Record<string, string>;
  saved_minutes: number;
  locked_item_ids: string[];
  movable_item_ids: string[];
  skipped_item_ids: string[];
  message?: string | null;
}

export const MODE_LABELS: Record<string, string> = { walk: '步行', transit: '大眾運輸', drive: '開車' };

// Place lookups and one travel-time matrix; the search itself is fast
const DAY_ROUTE_TIMEOUT_MS = 45000;

const coordsOf = (item: ItineraryItem): { lat: number; lng: number } | null => {
  const c = item.location?.coordinates || item.place?.coordinates || item.hotelInfo?.coordinates;
  return c && typeof c.lat === 'number' && typeof c.lng === 'number' ? { lat: c.lat, lng: c.lng } : null;
};

const isHotel = (item: ItineraryItem) => item.type === 'accommodation' || !!item.hotelInfo;
const hotelName = (item: ItineraryItem) => item.hotelInfo?.name || item.title || item.place?.name || '';

const toPoint = (item: ItineraryItem): RoutePoint => {
  const c = coordsOf(item)!;
  return { id: `hotel-${item.id}`, title: hotelName(item) || '住宿', lat: c.lat, lng: c.lng };
};

/**
 * Where the day starts and ends: last night's hotel and tonight's hotel.
 * A hotel item is "tonight's" when the same hotel shows up on a later day, or it's the check-in day.
 */
export const dayRoutePoints = (items: ItineraryItem[], day: number): { start?: RoutePoint; end?: RoutePoint } => {
  const hotels = items.filter((i) => isHotel(i) && coordsOf(i));
  const byTime = (a: ItineraryItem, b: ItineraryItem) => (a.time || '').localeCompare(b.time || '');
  const sleepsHere = (h: ItineraryItem) =>
    hotels.some((o) => o.day > h.day && hotelName(o) === hotelName(h)) ||
    !hotels.some((o) => o.day < h.day && hotelName(o) === hotelName(h));
  const lastNight = hotels.filter((h) => h.day === day - 1 && sleepsHere(h)).sort(byTime).pop();
  const today = hotels.filter((h) => h.day === day).sort(byTime);
  const tonight = today.filter(sleepsHere).pop();
  const start = lastNight || today.find((h) => !sleepsHere(h)) || tonight;
  return { start: start ? toPoint(start) : undefined, end: tonight ? toPoint(tonight) : undefined };
};

export const dayRouteService = {
  plan: async (tripId: string, day: number, items: ItineraryItem[], lockedItemIds?: string[]): Promise<DayRouteResult> => {
    const { start, end } = dayRoutePoints(items, day);
    const response = await apiClient.post<DayRouteResult>(
      `${API_CONFIG.BASE_URL}${API_CONFIG.API_V1}/trips/${tripId}/ai/day-route`,
      {
        day,
        items: items.filter((i) => i.day === day).map(toRequestItem),
        start_point: start || null,
        end_point: end || null,
        locked_item_ids: lockedItemIds ?? null,
        language: 'zh-TW',
      },
      { timeout: DAY_ROUTE_TIMEOUT_MS }
    );
    return response.data;
  },
};

/** Decode a Google encoded polyline into points (no Maps geometry library needed). */
export const decodePolyline = (encoded: string): Array<{ lat: number; lng: number }> => {
  const points: Array<{ lat: number; lng: number }> = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    lat += next();
    lng += next();
    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
};

export const formatMinutes = (minutes: number): string =>
  minutes >= 60 ? `${Math.floor(minutes / 60)} 小時${minutes % 60 ? ` ${minutes % 60} 分` : ''}` : `${minutes} 分鐘`;
