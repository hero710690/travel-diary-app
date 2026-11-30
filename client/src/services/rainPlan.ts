import apiClient from './api';
import { API_CONFIG } from '../config/api';
import { ItineraryItem } from '../types';
import { GapTravel } from './gapSuggestions';
import { toRequestItem } from './healthCheck';

export type Exposure = 'outdoor' | 'partly' | 'indoor' | 'unknown';

export interface DayForecast {
  date: string;
  description?: string | null;
  condition?: string | null;
  rain_probability?: number | null;
  max_temp?: number | null;
  min_temp?: number | null;
  rainy: boolean;
}

export interface RainAlternative {
  place_id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  rating?: number | null;
  rating_count: number;
  type_label?: string | null;
  primary_type?: string | null;
  hours_today?: string | null;
  travel_from_original?: GapTravel | null;
  warnings: string[];
  reason: string;
}

export interface RainItemPlan {
  item_id: string;
  title: string;
  time: string;
  duration: number;
  exposure: Exposure;
  note: string;
  alternatives: RainAlternative[];
}

export interface RainPlanResult {
  day: number;
  date?: string | null;
  weekday?: string | null;
  forecast?: DayForecast | null;
  forecast_message?: string | null;
  items: RainItemPlan[];
  ai_used: boolean;
}

export const EXPOSURE_STYLES: Record<Exposure, { label: string; badge: string }> = {
  outdoor: { label: '戶外', badge: 'bg-amber-50 border-amber-300 text-amber-800' },
  partly: { label: '部分戶外', badge: 'bg-yellow-50 border-yellow-300 text-yellow-800' },
  indoor: { label: '室內', badge: 'bg-green-50 border-green-300 text-green-800' },
  unknown: { label: '無法判斷', badge: 'bg-gray-50 border-gray-300 text-gray-600' },
};

// Place lookups, nearby searches, the forecast and one Gemini call
const RAIN_PLAN_TIMEOUT_MS = 60000;

export const rainPlanService = {
  plan: async (tripId: string, day: number, items: ItineraryItem[]): Promise<RainPlanResult> => {
    const response = await apiClient.post<RainPlanResult>(
      `${API_CONFIG.BASE_URL}${API_CONFIG.API_V1}/trips/${tripId}/ai/rain-plan`,
      { day, items: items.filter((item) => item.day === day).map(toRequestItem), language: 'zh-TW' },
      { timeout: RAIN_PLAN_TIMEOUT_MS }
    );
    return response.data;
  },
};

/**
 * Swap an itinerary item for its rain alternative, keeping its id, day, time and duration.
 * The original is named in the notes so it's easy to switch back. Returns a new array.
 */
export const applyRainAlternative = (items: ItineraryItem[], itemId: string, alt: RainAlternative): ItineraryItem[] =>
  items.map((item) => {
    if (item.id !== itemId) return item;
    const coordinates = { lat: alt.lat, lng: alt.lng };
    return {
      id: item.id,
      day: item.day,
      time: item.time,
      duration: item.duration,
      title: alt.name,
      description: alt.address,
      type: 'activity',
      location: { name: alt.name, address: alt.address, coordinates },
      notes: `雨天備案（原：${item.title}）${alt.reason ? `：${alt.reason}` : ''}`,
      place: {
        name: alt.name,
        place_id: alt.place_id,
        address: alt.address,
        formatted_address: alt.address,
        coordinates,
        rating: alt.rating || undefined,
        user_ratings_total: alt.rating_count || undefined,
        types: alt.primary_type ? [alt.primary_type] : [],
      },
    };
  });
