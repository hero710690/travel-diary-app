import apiClient from './api';
import { API_CONFIG } from '../config/api';
import { ItineraryItem, Place } from '../types';
import { itemTimeWindow, toRequestItem } from './healthCheck';

export type GapCategory = 'all' | 'sight' | 'cafe' | 'shopping' | 'food' | 'wishlist';

export const GAP_CATEGORIES: { key: GapCategory; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'wishlist', label: '願望清單' },
  { key: 'sight', label: '景點' },
  { key: 'shopping', label: '購物' },
  { key: 'cafe', label: '咖啡廳' },
  { key: 'food', label: '餐廳' },
];

/** Free slots shorter than this get no "這段可以做什麼？" prompt. */
export const MIN_GAP_MINUTES = 60;
/** The free time after the last item runs until this time ("HH:MM"). */
export const DAY_END = '21:00';

export interface ItineraryGap {
  key: string;           // `${day}-${afterId}-${beforeId}`
  day: number;
  afterItemId: string;
  beforeItemId: string | null;  // null after the last item when there is no hotel to head back to
  start: string;         // "HH:MM"
  end: string;
  minutes: number;
  endOfDay?: boolean;    // the slot after the day's last item (ends at DAY_END, or back at the hotel)
}

export interface GapTravel {
  minutes: number;
  mode: string;
  estimated: boolean;
}

export interface GapSuggestion {
  place_id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  rating?: number | null;
  rating_count: number;
  type_label?: string | null;
  primary_type?: string | null;
  start: string;
  duration: number;
  travel_in?: GapTravel | null;
  travel_out?: GapTravel | null;
  hours_today?: string | null;
  warnings: string[];
  reason: string;
  from_wishlist: boolean;
  interest?: number | null;
}

export interface GapSuggestionResult {
  day: number;
  date?: string | null;
  weekday?: string | null;
  start: string;
  end: string;
  category: GapCategory;
  suggestions: GapSuggestion[];
  message?: string | null;
  ai_used: boolean;
}

// Nearby search + several route calls + one Gemini call
const GAP_SUGGESTION_TIMEOUT_MS = 60000;

const toHHMM = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

const hasCoords = (item: ItineraryItem): boolean => {
  const c = item.location?.coordinates || item.place?.coordinates;
  return !!c && typeof c.lat === 'number' && typeof c.lng === 'number';
};

const isHotel = (item: ItineraryItem) => item.type === 'accommodation' || !!item.hotelInfo;
const hotelName = (item: ItineraryItem) => item.hotelInfo?.name || item.title || item.place?.name || '';

/** Check-in (first day at that hotel) or check-out (last day after earlier nights); stay days are not events. */
const hotelChange = (items: ItineraryItem[], hotel: ItineraryItem): boolean => {
  const same = items.filter((o) => isHotel(o) && hotelName(o) === hotelName(hotel));
  const earlier = same.some((o) => o.day < hotel.day);
  const later = same.some((o) => o.day > hotel.day);
  return !earlier || !later;
};

/** Checking in or out takes a moment at the hotel; it splits the free time around it. */
const HOTEL_STOP_MINUTES = 30;
const hotelWindow = (item: ItineraryItem): { start: number; end: number } | null => {
  const match = /^(\d{1,2}):(\d{2})/.exec(item.time || '');
  if (!match) return null;
  const start = Number(match[1]) * 60 + Number(match[2]);
  return { start, end: start + HOTEL_STOP_MINUTES };
};

/**
 * Free slots of at least MIN_GAP_MINUTES between consecutive items of a day, next to at least one located item,
 * plus the rest of the evening after the last item (until DAY_END, ending at that night's hotel if it has a location).
 */
export const findGaps = (items: ItineraryItem[], day: number): ItineraryGap[] => {
  const timeline = items
    .filter((item) => item.day === day && (!isHotel(item) || hotelChange(items, item)))
    .map((item) => ({ item, window: isHotel(item) ? hotelWindow(item) : itemTimeWindow(item) }))
    .filter((entry): entry is { item: ItineraryItem; window: { start: number; end: number } } => !!entry.window)
    .sort((a, b) => a.window.start - b.window.start);

  const gaps: ItineraryGap[] = [];
  let latestEnd = -1;
  let latestItem: ItineraryItem | null = null;
  timeline.forEach(({ item, window }) => {
    if (latestItem && window.start - latestEnd >= MIN_GAP_MINUTES && (hasCoords(latestItem) || hasCoords(item))) {
      gaps.push({
        key: `${day}-${latestItem.id}-${item.id}`,
        day,
        afterItemId: latestItem.id,
        beforeItemId: item.id,
        start: toHHMM(latestEnd),
        end: toHHMM(window.start),
        minutes: window.start - latestEnd,
      });
    }
    if (window.end > latestEnd) {
      latestEnd = Math.min(window.end, 24 * 60 - 1);
      latestItem = item;
    }
  });

  const dayEnd = Number(DAY_END.slice(0, 2)) * 60 + Number(DAY_END.slice(3));
  // That night's hotel: the latest accommodation item of the day (a check-in comes after a same-day check-out)
  const hotel = items
    .filter((item) => item.day === day && (item.type === 'accommodation' || !!item.hotelInfo) && hasCoords(item))
    .sort((a, b) => (a.time || '').localeCompare(b.time || ''))
    .pop();
  const last = latestItem as ItineraryItem | null;
  if (last && dayEnd - latestEnd >= MIN_GAP_MINUTES && (hasCoords(last) || hotel)) {
    gaps.push({
      key: `${day}-${last.id}-end`,
      day,
      afterItemId: last.id,
      beforeItemId: hotel ? hotel.id : null,
      start: toHHMM(latestEnd),
      end: DAY_END,
      minutes: dayEnd - latestEnd,
      endOfDay: true,
    });
  }
  return gaps;
};

export const formatGapLength = (minutes: number): string => {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest} 分鐘`;
  return rest ? `${hours} 小時 ${rest} 分` : `${hours} 小時`;
};

const toWishlistPlace = (place: Place) => {
  const coords = place.coordinates
    || (place.geometry?.location && typeof (place.geometry.location as any).lat === 'function'
      ? { lat: place.geometry.location.lat(), lng: place.geometry.location.lng() }
      : null);
  const placeId = place.place_id || place.placeId;
  if (!placeId || !coords || typeof coords.lat !== 'number' || typeof coords.lng !== 'number') return null;
  return {
    place_id: placeId,
    name: place.name,
    lat: coords.lat,
    lng: coords.lng,
    interest: place.userInterestRating && place.userInterestRating >= 1 ? Math.min(5, place.userInterestRating) : null,
    rating: place.rating || null,
    rating_count: place.user_ratings_total || 0,
  };
};

export const gapSuggestionService = {
  suggest: async (
    tripId: string,
    gap: ItineraryGap,
    items: ItineraryItem[],
    category: GapCategory,
    wishlist: Place[]
  ): Promise<GapSuggestionResult> => {
    const response = await apiClient.post<GapSuggestionResult>(
      `${API_CONFIG.BASE_URL}${API_CONFIG.API_V1}/trips/${tripId}/ai/gap-suggestions`,
      {
        day: gap.day,
        items: items.filter((item) => item.day === gap.day).map(toRequestItem),
        after_item_id: gap.afterItemId,
        before_item_id: gap.beforeItemId,
        start: gap.start,
        end: gap.end,
        category,
        wishlist: wishlist.map(toWishlistPlace).filter(Boolean).slice(0, 50),
        language: 'zh-TW',
      },
      { timeout: GAP_SUGGESTION_TIMEOUT_MS }
    );
    return response.data;
  },
};

/** Itinerary item for an accepted suggestion; the reason is kept in the notes so it's still visible after saving. */
export const suggestionToItem = (suggestion: GapSuggestion, day: number): ItineraryItem => {
  const coordinates = { lat: suggestion.lat, lng: suggestion.lng };
  return {
    id: `${suggestion.place_id}_${day}_${Date.now()}`,
    day,
    time: suggestion.start,
    title: suggestion.name,
    description: suggestion.address,
    location: { name: suggestion.name, address: suggestion.address, coordinates },
    duration: suggestion.duration,
    type: 'activity',
    notes: suggestion.reason ? `AI 推薦：${suggestion.reason}` : 'AI 推薦',
    place: {
      name: suggestion.name,
      place_id: suggestion.place_id,
      address: suggestion.address,
      formatted_address: suggestion.address,
      coordinates,
      rating: suggestion.rating || undefined,
      user_ratings_total: suggestion.rating_count || undefined,
      types: suggestion.primary_type ? [suggestion.primary_type] : [],
    },
  };
};
