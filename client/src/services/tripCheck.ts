import apiClient from './api';
import { API_CONFIG } from '../config/api';
import { ItineraryItem } from '../types';
import { HealthCheckIssue, toRequestItem } from './healthCheck';

export interface TripIssue extends HealthCheckIssue {
  day?: number | null;
}

export interface CityStay {
  key: string;
  name: string;
  days: number[];
  start_date?: string | null;
  end_date?: string | null;
  issues: TripIssue[];
}

export interface TripCheckResult {
  cities: CityStay[];
  connections: TripIssue[];
  unchecked_item_ids: string[];
  days_checked: number;
  ai_used: boolean;
}

// Every day's check plus cross-day checks and one Gemini call
const TRIP_CHECK_TIMEOUT_MS = 120000;

const toTripItem = (item: ItineraryItem) => {
  const transport = item.busInfo || item.trainInfo;
  return {
    ...toRequestItem(item),
    day: item.day,
    arrival_city: transport?.arrival?.city || item.flightInfo?.arrival?.airport || null,
    departure_city: transport?.departure?.city || item.flightInfo?.departure?.airport || null,
  };
};

/** Signature of the whole itinerary's times, to tell when a result is out of date. */
export const tripSignature = (items: ItineraryItem[]): string =>
  JSON.stringify(
    items
      .map((i) => [i.id, i.day, i.time, i.duration])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
  );

export const tripCheckService = {
  checkTrip: async (tripId: string, items: ItineraryItem[]): Promise<TripCheckResult> => {
    const response = await apiClient.post<TripCheckResult>(
      `${API_CONFIG.BASE_URL}${API_CONFIG.API_V1}/trips/${tripId}/ai/trip-check`,
      { items: items.filter((i) => i.day >= 1).map(toTripItem), language: 'zh-TW' },
      { timeout: TRIP_CHECK_TIMEOUT_MS }
    );
    return response.data;
  },
};

export const formatDayRange = (days: number[]): string =>
  days.length === 1 ? `Day ${days[0]}` : `Day ${days[0]}–${days[days.length - 1]}`;
