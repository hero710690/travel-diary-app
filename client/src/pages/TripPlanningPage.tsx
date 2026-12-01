import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from 'react-query';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { format, addDays, differenceInDays } from 'date-fns';
import { tripsService } from '../services/trips';
import { sharingService } from '../services/sharing';
import { Trip, ItineraryItem, FlightInfo, BusInfo, TrainInfo } from '../types';
import { safeParseDate, addDaysToDate, getDaysDifferenceIgnoreTime, combineDateAndTime, parseDurationText } from '../utils/dateUtils';
import { safeExtractCoordinates, safeExtractPlaceCoordinates } from '../utils/coordinateUtils';
import GoogleMap, { HealthOverlay } from '../components/GoogleMap';
import PlacesSearch from '../components/PlacesSearch';
import HotelSearch from '../components/HotelSearch';
import FlightForm from '../components/FlightForm';
import BusForm from '../components/BusForm';
import TrainForm from '../components/TrainForm';
import DraggablePlace from '../components/DraggablePlace';
import ItineraryDay from '../components/ItineraryDay';
import LoadingSpinner from '../components/LoadingSpinner';
import ShareModal from '../components/ShareModal';
import TripHealthCheckPanel, { IssueResolution } from '../components/TripHealthCheckPanel';
import GapSuggestionPanel from '../components/GapSuggestionPanel';
import RainPlanPanel from '../components/RainPlanPanel';
import DayRoutePanel, { RouteView } from '../components/DayRoutePanel';
import { dayRouteService, DayRouteResult, decodePolyline } from '../services/dayRoute';
import TripCheckPanel from '../components/TripCheckPanel';
import { tripCheckService, tripSignature, TripCheckResult, TripIssue } from '../services/tripCheck';
import {
  applyRainAlternative,
  rainPlanService,
  RainAlternative,
  RainItemPlan,
  RainPlanResult,
} from '../services/rainPlan';
import {
  findGaps,
  gapSuggestionService,
  suggestionToItem,
  GapCategory,
  GapSuggestion,
  GapSuggestionResult,
  ItineraryGap,
} from '../services/gapSuggestions';
import {
  healthCheckService,
  applyHealthAction,
  daySignature,
  HealthCheckAction,
  HealthCheckIssue,
  HealthCheckResult,
} from '../services/healthCheck';
import toast from 'react-hot-toast';
import {
  ArrowLeftIcon,
  PlusIcon,
  MapIcon,
  CalendarIcon,
  ClockIcon,
  UsersIcon,
  EyeIcon,
  PencilIcon as PencilIconOutline,
  BuildingOfficeIcon,
  XMarkIcon,
  ShareIcon,
  ShieldCheckIcon,
} from '@heroicons/react/24/outline';

interface Place {
  place_id: string;
  name: string;
  formatted_address: string;
  geometry?: {
    location: google.maps.LatLng;
  };
  photos?: google.maps.places.PlacePhoto[];
  rating?: number;
  types?: string[];
  user_ratings_total?: number;
  vicinity?: string;
  address_components?: google.maps.GeocoderAddressComponent[];
  plus_code?: google.maps.places.PlacePlusCode;
  business_status?: string;
  editorial_summary?: string;
}

// Hotel Form Component
const HotelFormComponent: React.FC<{
  onSubmit: (hotelInfo: any) => void;
  onCancel: () => void;
  tripStartDate?: string;
  tripEndDate?: string;
  initialData?: any;
}> = ({ onSubmit, onCancel, tripStartDate, tripEndDate, initialData }) => {
  const [formData, setFormData] = useState({
    name: initialData?.name || '',
    address: initialData?.address || '',
    checkInDate: initialData?.checkInDate || tripStartDate || '',
    checkOutDate: initialData?.checkOutDate || tripEndDate || '',
    checkInTime: initialData?.checkInTime || '15:00', // Default 3:00 PM
    checkOutTime: initialData?.checkOutTime || '11:00', // Default 11:00 AM
    nights: initialData?.nights || 1,
    roomType: initialData?.roomType || '',
    confirmationNumber: initialData?.confirmationNumber || '',
    phone: initialData?.phone || '',
    rating: initialData?.rating || 0,
    pricePerNight: initialData?.pricePerNight || '',
    totalPrice: initialData?.totalPrice || '',
    notes: initialData?.notes || '', // Add notes field
    coordinates: initialData?.coordinates || undefined as { lat: number; lng: number } | undefined
  });
  const [selectedPlace, setSelectedPlace] = useState<any>(null);

  const handleHotelSelect = (hotel: any) => {
    console.log('Selected hotel:', hotel);
    setSelectedPlace(hotel);
    setFormData(prev => ({
      ...prev,
      name: hotel.name,
      address: hotel.formatted_address,
      rating: hotel.rating && hotel.rating > 0 ? hotel.rating : undefined,
      coordinates: safeExtractPlaceCoordinates(hotel)
    }));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!formData.name || !formData.address) {
      toast.error('Please select a hotel from the search results');
      return;
    }
    
    // Calculate nights
    const checkIn = new Date(formData.checkInDate);
    const checkOut = new Date(formData.checkOutDate);
    const nights = Math.ceil((checkOut.getTime() - checkIn.getTime()) / (1000 * 60 * 60 * 24));
    
    if (nights <= 0) {
      toast.error('Check-out date must be after check-in date');
      return;
    }
    
    const hotelInfo = {
      ...formData,
      nights,
      pricePerNight: formData.pricePerNight ? parseFloat(formData.pricePerNight) : undefined,
      totalPrice: formData.totalPrice ? parseFloat(formData.totalPrice) : undefined
    };
    
    onSubmit(hotelInfo);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label className="block text-sm font-medium text-gray-700 text-left mb-1">
          Search & Select Hotel *
        </label>
        <HotelSearch
          onHotelSelect={handleHotelSelect}
          placeholder="Search for hotels..."
          className="w-full"
        />
        {selectedPlace && (
          <div className="mt-2 p-3 bg-blue-50 border border-blue-200 rounded-md">
            <div className="flex items-start">
              <BuildingOfficeIcon className="h-5 w-5 text-blue-600 mr-2 mt-0.5" />
              <div className="flex-1">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-medium text-gray-900">{selectedPlace.name}</h4>
                  {selectedPlace.rating && selectedPlace.rating > 0 && (
                    <div className="flex items-center">
                      <span className="text-xs text-yellow-600 font-medium">
                        ⭐ {selectedPlace.rating}
                      </span>
                    </div>
                  )}
                </div>
                <p className="text-xs text-gray-600 mt-1">{selectedPlace.formatted_address}</p>
                {selectedPlace.price_level && (
                  <div className="mt-1">
                    <span className="text-xs text-green-600">
                      {'$'.repeat(selectedPlace.price_level)} Price Level
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-sm font-medium text-gray-700 text-left mb-1">
            Check-in Date *
          </label>
          <input
            type="date"
            required
            value={formData.checkInDate}
            onChange={(e) => setFormData({ ...formData, checkInDate: e.target.value })}
            className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 text-left mb-1">
            Check-out Date *
          </label>
          <input
            type="date"
            required
            value={formData.checkOutDate}
            onChange={(e) => setFormData({ ...formData, checkOutDate: e.target.value })}
            className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-sm font-medium text-gray-700 text-left mb-1">
            Check-in Time
          </label>
          <input
            type="time"
            value={formData.checkInTime}
            onChange={(e) => setFormData({ ...formData, checkInTime: e.target.value })}
            className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
            placeholder="15:00"
          />
          <p className="text-xs text-gray-500 mt-1">Default: 3:00 PM if not specified</p>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 text-left mb-1">
            Check-out Time
          </label>
          <input
            type="time"
            value={formData.checkOutTime}
            onChange={(e) => setFormData({ ...formData, checkOutTime: e.target.value })}
            className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
            placeholder="11:00"
          />
          <p className="text-xs text-gray-500 mt-1">Default: 11:00 AM if not specified</p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-sm font-medium text-gray-700 text-left mb-1">
            Room Type
          </label>
          <select
            value={formData.roomType}
            onChange={(e) => setFormData({ ...formData, roomType: e.target.value })}
            className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="">Select room type</option>
            <option value="Standard Room">Standard Room</option>
            <option value="Deluxe Room">Deluxe Room</option>
            <option value="Suite">Suite</option>
            <option value="Executive Room">Executive Room</option>
            <option value="Family Room">Family Room</option>
            <option value="Single Room">Single Room</option>
            <option value="Double Room">Double Room</option>
            <option value="Twin Room">Twin Room</option>
          </select>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 text-left mb-1">
            Total Price ($)
          </label>
          <input
            type="number"
            step="0.01"
            value={formData.totalPrice}
            onChange={(e) => setFormData({ ...formData, totalPrice: e.target.value })}
            className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
            placeholder="0.00"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-sm font-medium text-gray-700 text-left mb-1">
            Price per Night ($)
          </label>
          <input
            type="number"
            step="0.01"
            value={formData.pricePerNight}
            onChange={(e) => setFormData({ ...formData, pricePerNight: e.target.value })}
            className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
            placeholder="0.00"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 text-left mb-1">
            Confirmation Number
          </label>
          <input
            type="text"
            value={formData.confirmationNumber}
            onChange={(e) => setFormData({ ...formData, confirmationNumber: e.target.value })}
            className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
            placeholder="Enter confirmation number"
          />
        </div>
      </div>

      <div>
        <label className="block text-sm font-medium text-gray-700 text-left mb-1">
          Notes
        </label>
        <textarea
          value={formData.notes}
          onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
          className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"
          placeholder="Add any special requests, preferences, or notes about this hotel stay..."
          rows={3}
        />
      </div>

      {formData.checkInDate && formData.checkOutDate && (
        <div className="bg-gray-50 p-3 rounded-md">
          <div className="text-sm text-gray-600">
            <strong>Stay Duration:</strong> {
              Math.ceil((new Date(formData.checkOutDate).getTime() - new Date(formData.checkInDate).getTime()) / (1000 * 60 * 60 * 24))
            } night{Math.ceil((new Date(formData.checkOutDate).getTime() - new Date(formData.checkInDate).getTime()) / (1000 * 60 * 60 * 24)) !== 1 ? 's' : ''}
          </div>
          {formData.pricePerNight && (
            <div className="text-sm text-gray-600 mt-1">
              <strong>Estimated Total:</strong> ${(
                parseFloat(formData.pricePerNight) * 
                Math.ceil((new Date(formData.checkOutDate).getTime() - new Date(formData.checkInDate).getTime()) / (1000 * 60 * 60 * 24))
              ).toFixed(2)}
            </div>
          )}
        </div>
      )}

      <div className="flex justify-end space-x-3 pt-4">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
        >
          Cancel
        </button>
        <button
          type="submit"
          className="px-4 py-2 text-sm font-medium text-white bg-blue-600 border border-transparent rounded-md hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
        >
          Add Hotel Stay
        </button>
      </div>
    </form>
  );
};

interface TripPlanningPageProps {
  sharedTripData?: any;
  isSharedMode?: boolean;
  shareToken?: string;
}

const TripPlanningPage: React.FC<TripPlanningPageProps> = ({ 
  sharedTripData, 
  isSharedMode = false, 
  shareToken 
}) => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [selectedPlaces, setSelectedPlaces] = useState<Place[]>([]);
  const [mapCenter, setMapCenter] = useState({ lat: 48.8566, lng: 2.3522 }); // Default to Paris
  const [itinerary, setItinerary] = useState<ItineraryItem[]>([]);
  const [isMapReady, setIsMapReady] = useState(false);

  // Collaborative Editing State
  const [activeCollaborators, setActiveCollaborators] = useState<Array<{
    id: string;
    name: string;
    email: string;
    color: string;
    lastSeen: Date;
    currentlyEditing?: string; // item ID they're editing
  }>>([]);
  const [isCollaborativeMode, setIsCollaborativeMode] = useState(false);
  const [lastSyncTime, setLastSyncTime] = useState<Date>(new Date());
  const [pendingChanges, setPendingChanges] = useState<string[]>([]);

  // Consistent time formatting function (same as SharedTripPage)
  const formatTime = (timeString: string) => {
    if (!timeString) return '';
    
    try {
      // Handle different time formats
      if (timeString.includes(':')) {
        // Already in HH:MM format
        const [hours, minutes] = timeString.split(':');
        const hour = parseInt(hours, 10);
        const min = minutes.padStart(2, '0');
        
        // Convert to 12-hour format with AM/PM
        if (hour === 0) {
          return `12:${min} AM`;
        } else if (hour < 12) {
          return `${hour}:${min} AM`;
        } else if (hour === 12) {
          return `12:${min} PM`;
        } else {
          return `${hour - 12}:${min} PM`;
        }
      } else {
        // If it's just a number, treat as hour
        const hour = parseInt(timeString, 10);
        if (hour === 0) return '12:00 AM';
        if (hour < 12) return `${hour}:00 AM`;
        if (hour === 12) return '12:00 PM';
        return `${hour - 12}:00 PM`;
      }
    } catch {
      return timeString; // Return original if parsing fails
    }
  };

  // Get time from item with fallback
  const getItemTime = (item: any) => {
    return item.time || item.start_time || '';
  };

  // Helper function to determine hotel check-in/check-out status (same as TripDetailPage)
  const getHotelStatus = (hotelItem: any, allItems: any[]) => {
    // Get hotel name from multiple possible sources
    const hotelName = hotelItem.hotelInfo?.name || 
                     hotelItem.title || 
                     hotelItem.customTitle || 
                     hotelItem.place?.name;
    
    console.log('🏨 TripPlanningPage getHotelStatus debug:', {
      hotelName,
      itemId: hotelItem.id,
      hasHotelInfo: !!hotelItem.hotelInfo,
      hasPlace: !!hotelItem.place,
      placeTypes: hotelItem.place?.types
    });
    
    // Find all occurrences of this hotel in the itinerary
    const allHotelOccurrences = allItems.filter(item => {
      const itemHotelName = item.hotelInfo?.name || 
                           item.title || 
                           item.customTitle || 
                           item.place?.name;
      
      // Check if this is a hotel/accommodation item
      const isHotelItem = item.type === 'accommodation' || !!item.hotelInfo;
      
      const matches = itemHotelName === hotelName && isHotelItem;
      
      if (matches) {
        console.log('🏨 Found matching hotel occurrence:', {
          itemId: item.id,
          name: itemHotelName,
          day: item.day,
          time: item.time
        });
      }
      
      return matches;
    });
    
    console.log('🏨 All hotel occurrences found:', allHotelOccurrences.length);
    
    // Sort by day and time to determine sequence
    const sortedOccurrences = allHotelOccurrences.sort((a, b) => {
      // First sort by day
      const dayA = a.day || 1;
      const dayB = b.day || 1;
      if (dayA !== dayB) {
        return dayA - dayB;
      }
      // Then sort by time
      const timeA = a.time || '00:00';
      const timeB = b.time || '00:00';
      return timeA.localeCompare(timeB);
    });
    
    // Find current item index
    const currentItemIndex = sortedOccurrences.findIndex(item => 
      item === hotelItem || (
        (item.day || 1) === (hotelItem.day || 1) && 
        (item.time) === (hotelItem.time) &&
        (item.hotelInfo?.name || item.title || item.customTitle || item.place?.name) === hotelName
      )
    );
    
    const isFirstOccurrence = currentItemIndex === 0;
    const isLastOccurrence = currentItemIndex === sortedOccurrences.length - 1;
    const isSingleDay = sortedOccurrences.length === 1;
    
    const result = {
      isCheckIn: isFirstOccurrence && !isSingleDay,
      isCheckOut: isLastOccurrence,
      isStay: !isFirstOccurrence && !isLastOccurrence
    };
    
    console.log('🏨 Hotel status calculation result:', {
      currentItemIndex,
      isFirstOccurrence,
      isLastOccurrence,
      isSingleDay,
      totalOccurrences: sortedOccurrences.length,
      result
    });
    
    return result;
  };

  // Hotel Stay State
  const [showHotelModal, setShowHotelModal] = useState(false);
  const [hotelStays, setHotelStays] = useState<Array<{
    id: string;
    hotelInfo: any; // HotelInfo type
    startDay: number;
    endDay: number;
  }>>([]);
  
  // Hotel Editing State
  const [editingHotel, setEditingHotel] = useState<{
    id: string;
    hotelInfo: any;
    startDay: number;
    endDay: number;
  } | null>(null);
  const [showHotelEditModal, setShowHotelEditModal] = useState(false);

  // Transportation State
  const [showFlightModal, setShowFlightModal] = useState(false);
  const [showBusModal, setShowBusModal] = useState(false);
  const [showTrainModal, setShowTrainModal] = useState(false);

  // Share State
  const [showShareModal, setShowShareModal] = useState(false);

  // Timeline navigation state
  const [selectedDay, setSelectedDay] = useState<number>(1);
  const [showAllDays, setShowAllDays] = useState<boolean>(false);

  // AI health check state (null = panel closed, map card shows place search as before)
  const [healthCheck, setHealthCheck] = useState<{
    day: number;
    status: 'loading' | 'done' | 'error';
    result?: HealthCheckResult;
    error?: string;
    signature?: string;
  } | null>(null);
  const [healthResolutions, setHealthResolutions] = useState<Record<string, IssueResolution>>({});
  const [healthFocus, setHealthFocus] = useState<{ issueId: string; itemId: string | null } | null>(null);
  const healthRequestRef = useRef(0);
  // AI gap suggestions (補空檔推薦) - shares the Map View card slot with the health check panel
  const [gapPanel, setGapPanel] = useState<{
    gap: ItineraryGap;
    category: GapCategory;
    status: 'loading' | 'done' | 'error';
    result?: GapSuggestionResult;
    error?: string;
    signature?: string;
  } | null>(null);
  const [gapAddedPlaceIds, setGapAddedPlaceIds] = useState<string[]>([]);
  const [gapFocusPlaceId, setGapFocusPlaceId] = useState<string | null>(null);
  const gapRequestRef = useRef(0);
  const gapCacheRef = useRef<Record<string, GapSuggestionResult>>({});
  // AI rain plan (雨天備案) - same Map View card slot; planning aid only, nothing extra is saved
  const [rainPlan, setRainPlan] = useState<{
    day: number;
    status: 'loading' | 'done' | 'error';
    result?: RainPlanResult;
    error?: string;
    signature?: string;
  } | null>(null);
  const [rainSwapped, setRainSwapped] = useState<Record<string, string>>({});
  const [rainFocusItemId, setRainFocusItemId] = useState<string | null>(null);
  const rainRequestRef = useRef(0);
  // Whole-trip check grouped by city (整趟健檢) - same Map View card slot
  const [tripCheck, setTripCheck] = useState<{
    status: 'loading' | 'done' | 'error';
    result?: TripCheckResult;
    error?: string;
    signature?: string;
  } | null>(null);
  const [tripResolutions, setTripResolutions] = useState<Record<string, IssueResolution>>({});
  const [tripFocus, setTripFocus] = useState<{ issueId: string; day: number | null; itemId: string | null } | null>(null);
  const tripRequestRef = useRef(0);
  // Suggested route for one day (建議路徑) - same Map View card slot
  const [dayRoute, setDayRoute] = useState<{
    day: number;
    status: 'loading' | 'done' | 'error';
    result?: DayRouteResult;
    error?: string;
    signature?: string;
    applied?: boolean;
    lockedItemIds?: string[];   // what was asked for, so a retry after an error keeps the locks
  } | null>(null);
  const [routeView, setRouteView] = useState<RouteView>('suggested');
  const routeRequestRef = useRef(0);

  // Get visible days based on timeline selection
  const getVisibleDays = () => {
    if (showAllDays) {
      return days;
    }
    return days.filter(day => day.dayNumber === selectedDay);
  };

  // Function to find hotel for a specific day and update map center
  const centerMapOnDayHotel = (dayNumber: number) => {
    // Find hotel items for the specific day
    const dayHotelItems = itinerary.filter(item => {
      const isHotelItem = item.type === 'accommodation' || !!item.hotelInfo;
      return isHotelItem && item.day === dayNumber;
    });

    console.log('🔍 Debug: Found', dayHotelItems.length, 'hotel items for day', dayNumber);
    
    if (dayHotelItems.length > 0) {
      // Debug each hotel item
      dayHotelItems.forEach((item, index) => {
        console.log(`🏨 Hotel ${index + 1}:`, {
          title: item.title,
          storedStatus: (item as any).hotelStatus,
          hasCalculatedStatus: !!(item as any).calculatedHotelStatus,
          coordinates: item.location?.coordinates || item.place?.coordinates,
          hotelInfo: !!item.hotelInfo
        });
      });

      // Calculate hotel status for each item using the same logic as the component
      const hotelItemsWithStatus = dayHotelItems.map(item => {
        const calculatedStatus = getHotelStatus(item, itinerary);
        return {
          ...item,
          calculatedHotelStatus: calculatedStatus
        };
      });

      // Prioritize check-in hotel first, then any hotel for the day
      const checkInHotel = hotelItemsWithStatus.find(item => 
        (item as any).hotelStatus === 'Check-in' || 
        item.calculatedHotelStatus?.isCheckIn
      );
      
      const hotelItem = checkInHotel || hotelItemsWithStatus[0]; // Use check-in hotel if available, otherwise first hotel
      const coordinates = hotelItem.location?.coordinates || hotelItem.place?.coordinates;
      
      // Validate coordinates are valid numbers
      const isValidCoordinates = (coords: any) => {
        return coords && 
               typeof coords.lat === 'number' && 
               typeof coords.lng === 'number' && 
               !isNaN(coords.lat) && 
               !isNaN(coords.lng) &&
               isFinite(coords.lat) && 
               isFinite(coords.lng);
      };
      
      if (isValidCoordinates(coordinates)) {
        const hotelStatus = (hotelItem as any).hotelStatus || 
                           (hotelItem.calculatedHotelStatus?.isCheckIn ? 'Check-in' : 
                            hotelItem.calculatedHotelStatus?.isCheckOut ? 'Check-out' : 'Stay');
        
        console.log('🏨 Centering map on', hotelStatus, 'hotel for day', dayNumber, ':', hotelItem.title, coordinates);
        setMapCenter(coordinates!); // Use non-null assertion since we validated coordinates
        return true;
      } else {
        console.log('❌ Invalid coordinates for hotel:', hotelItem.title, 'coordinates:', coordinates);
        
        // Try to geocode the hotel address as fallback
        if (hotelItem.hotelInfo?.address || hotelItem.location?.address || hotelItem.place?.formatted_address) {
          const address = hotelItem.hotelInfo?.address || hotelItem.location?.address || hotelItem.place?.formatted_address;
          console.log('🔍 Attempting to geocode hotel address:', address);
          
          // Use Google Geocoding API to get coordinates from address
          const geocoder = new google.maps.Geocoder();
          geocoder.geocode({ address: address }, (results, status) => {
            if (status === 'OK' && results && results[0]) {
              const location = results[0].geometry.location;
              const geocodedCoords = {
                lat: location.lat(),
                lng: location.lng()
              };
              
              console.log('✅ Successfully geocoded hotel address:', geocodedCoords);
              setMapCenter(geocodedCoords);
            } else {
              console.log('❌ Failed to geocode hotel address:', status);
            }
          });
          
          return true; // Return true since we're attempting geocoding
        }
      }
    }
    
    console.log('🗺️ No hotel found for day', dayNumber, ', keeping current map center');
    return false;
  };

  // Fetch trip data (either from regular API or use shared data)
  const { data: tripData, isLoading } = useQuery(
    ['trip', id, shareToken],
    () => {
      if (isSharedMode && sharedTripData) {
        return Promise.resolve(sharedTripData);
      }
      return tripsService.getTrip(id!);
    },
    {
      enabled: !!id || (isSharedMode && !!sharedTripData),
      onSuccess: (trip) => {
        
        // Transform backend itinerary to frontend format
        if (trip.itinerary && trip.itinerary.length > 0) {
          const transformedItinerary = trip.itinerary.map((item: any, index: number) => {
            // Prioritize explicit day field, fallback to date calculation
            let dayNumber;
            
            if (item.day && typeof item.day === 'number' && item.day > 0) {
              // Use explicit day field if available
              dayNumber = item.day;
              console.log('📅 Using explicit day field:', dayNumber, 'for item:', item.custom_title || item.place?.name);
            } else {
              // Calculate day number from date using safe date parsing (fallback)
              const tripStartDate = safeParseDate(trip.startDate || (trip as any).start_date);
              const itemDate = safeParseDate(item.date);
              
              // Use the new utility function to avoid timezone issues
              const dayDifference = getDaysDifferenceIgnoreTime(tripStartDate, itemDate);
              // Ensure day number is at least 1, even if the item date is before trip start
              dayNumber = Math.max(1, dayDifference + 1);
              
              console.log('📅 Day calculation debug (fallback):', {
                tripStartDate: tripStartDate.toISOString(),
                itemDate: itemDate.toISOString(),
                tripStartDateLocal: tripStartDate.toString(),
                itemDateLocal: itemDate.toString(),
                dayDifference,
                calculatedDay: dayNumber,
                itemIndex: index,
                itemTitle: item.custom_title || item.place?.name
              });
            }

            // Check if this is a flight item
            const isFlightItem = item.flightInfo || (item.place?.types && item.place.types.includes('flight'));
            const isAccommodationItem = item.hotelInfo || item.type === 'accommodation';
            const isBusItem = item.busInfo || (item.place?.types && item.place.types.includes('bus'));
            const isTrainItem = item.trainInfo || (item.place?.types && item.place.types.includes('train'));
            
            console.log('🔍 Loading item debug:', {
              itemIndex: index,
              hasFlightInfo: !!item.flightInfo,
              hasBusInfo: !!item.busInfo,
              hasTrainInfo: !!item.trainInfo,
              hasHotelInfo: !!item.hotelInfo,
              placeTypes: item.place?.types,
              isFlightItem,
              isBusItem,
              isTrainItem,
              isAccommodationItem,
              customTitle: item.custom_title,
              placeName: item.place?.name
            });

            // Generate a unique ID if _id is not available
            const itemId = item._id || item.id || `${item.place?.place_id || 'item'}_${index}_${Date.now()}`;

            return {
              id: itemId,
              day: dayNumber,
              time: item.start_time || '09:00',
              title: item.custom_title || item.place?.name || 'Activity',
              description: item.custom_description || item.place?.address || '',
              location: {
                name: item.place?.name || '',
                address: item.place?.address || '',
                coordinates: item.place?.coordinates || undefined,
              },
              // Transport durations used to be mis-parsed ("2h 30m" -> 13800 min); recompute them from the duration text
              duration: (isFlightItem || isBusItem || isTrainItem
                ? parseDurationText((item.flightInfo || item.busInfo || item.trainInfo)?.duration)
                : null) || item.estimated_duration || (isFlightItem || isBusItem || isTrainItem ? 120 : 60),
              type: isFlightItem ? 'flight' as const : isBusItem ? 'bus' as const : isTrainItem ? 'train' as const : isAccommodationItem ? 'accommodation' as const : 'activity' as const,
              notes: item.notes || '',
              userRating: item.userRating || undefined,
              flightInfo: item.flightInfo || undefined,
              busInfo: item.busInfo || undefined,
              trainInfo: item.trainInfo || undefined,
              hotelInfo: item.hotelInfo || undefined,
              place: item.place || undefined,
            };
          });
          
          console.log('📥 Loaded and transformed itinerary:', transformedItinerary);
          setItinerary(transformedItinerary);
        } else {
          console.log('📥 No itinerary data found, setting empty array');
          setItinerary([]);
        }
        
        // Set map center based on destination
        if (trip.destination) {
          console.log('🗺️ Setting map center for destination:', trip.destination);
          geocodeDestination(trip.destination);
        }
      },
    }
  );

  // Update itinerary mutation
  const updateItineraryMutation = useMutation(
    (transformedItinerary: any[]) => (isSharedMode && shareToken
      // Edit-enabled share link: there is no trip id in the URL and the visitor may not be logged in
      ? sharingService.updateSharedItinerary(shareToken, transformedItinerary, new URLSearchParams(window.location.search).get('password') || undefined)
      : tripsService.updateItinerary(id!, transformedItinerary)),
    {
      onSuccess: () => {
        queryClient.invalidateQueries(['trip', id]);
        toast.success('Itinerary updated successfully!');
      },
      onError: (error: any) => {
        console.error('❌ Itinerary save error:', error);
        const message = error.response?.data?.detail || error.response?.data?.message || error.message || 'Failed to update itinerary';
        toast.error(`Server error while saving itinerary: ${message}`);
      },
    }
  );

  const geocodeDestination = (destination: string) => {
    console.log('🔍 Attempting to geocode destination:', destination);
    
    const attemptGeocode = () => {
      if (window.google && window.google.maps && window.google.maps.Geocoder) {
        console.log('✅ Google Maps Geocoder available');
        const geocoder = new google.maps.Geocoder();
        
        geocoder.geocode({ address: destination }, (results, status) => {
          console.log('📍 Geocoding result:', status, results);
          
          if (status === 'OK' && results && results[0]) {
            const location = results[0].geometry.location;
            const newCenter = {
              lat: location.lat(),
              lng: location.lng(),
            };
            
            console.log('🎯 Setting map center to:', newCenter);
            setMapCenter(newCenter);
            setIsMapReady(true);
            
            // Also log the formatted address
            console.log('📍 Geocoded address:', results[0].formatted_address);
          } else {
            console.error('❌ Geocoding failed:', status);
            // Fallback to default location for the destination
            setDefaultLocationForDestination(destination);
          }
        });
      } else {
        console.log('⏳ Google Maps not ready, retrying in 1 second...');
        setTimeout(attemptGeocode, 1000);
      }
    };

    attemptGeocode();
  };

  const setDefaultLocationForDestination = (destination: string) => {
    // Set reasonable defaults for common destinations
    const dest = destination.toLowerCase();
    let defaultCenter = { lat: 48.8566, lng: 2.3522 }; // Paris default
    
    if (dest.includes('paris')) {
      defaultCenter = { lat: 48.8566, lng: 2.3522 };
    } else if (dest.includes('london')) {
      defaultCenter = { lat: 51.5074, lng: -0.1278 };
    } else if (dest.includes('new york') || dest.includes('nyc')) {
      defaultCenter = { lat: 40.7128, lng: -74.0060 };
    } else if (dest.includes('tokyo')) {
      defaultCenter = { lat: 35.6762, lng: 139.6503 };
    } else if (dest.includes('rome')) {
      defaultCenter = { lat: 41.9028, lng: 12.4964 };
    } else if (dest.includes('barcelona')) {
      defaultCenter = { lat: 41.3851, lng: 2.1734 };
    } else if (dest.includes('amsterdam')) {
      defaultCenter = { lat: 52.3676, lng: 4.9041 };
    } else if (dest.includes('berlin')) {
      defaultCenter = { lat: 52.5200, lng: 13.4050 };
    }
    
    console.log('🗺️ Using default location for', destination, ':', defaultCenter);
    setMapCenter(defaultCenter);
    setIsMapReady(true);
  };

  const handlePlaceSelect = (place: Place) => {
    console.log('🎯 TripPlanningPage: Place selected from', place.name ? 'MAP/SEARCH' : 'UNKNOWN');
    console.log('🎯 Place data received:', {
      place_id: place.place_id,
      name: place.name,
      rating: place.rating,
      types: place.types,
      source: place.name && place.rating ? 'COMPLETE_DATA' : 'INCOMPLETE_DATA'
    });
    
    setSelectedPlaces(prev => {
      const exists = prev.find(p => p.place_id === place.place_id);
      
      if (!exists) {
        console.log('✅ Adding new place to selected places:', place.name);
        console.log('✅ Place will show with rating:', place.rating ? `${place.rating} stars` : 'No rating');
        return [...prev, place];
      } else {
        console.log('⚠️ Place already exists:', place.name);
        return prev;
      }
    });

    // Update map center to selected place
    if (place.geometry?.location) {
      const coordinates = safeExtractCoordinates(place.geometry.location);
      if (coordinates) {
        setMapCenter(coordinates);
      }
    }
  };

  const handleMapPlaceSelect = (place: any) => {
    console.log('🗺️ Map place selected (RAW DATA):', place);
    console.log('🗺️ Comparing to search format - Name:', place?.name, 'Rating:', place?.rating, 'Types:', place?.types);
    
    // Don't process if we don't have a valid place_id
    if (!place?.place_id) {
      console.log('❌ No valid place_id found, skipping place selection');
      return;
    }
    
    // Create place object that matches the search data format exactly
    const newPlace: Place = {
      place_id: place.place_id,
      name: place.name || place.vicinity || place.formatted_address || 'Unknown Location',
      formatted_address: place.formatted_address || place.vicinity || '',
      geometry: place.geometry,
      rating: place.rating, // Direct pass-through like search
      types: place.types || [],
      user_ratings_total: place.user_ratings_total,
      vicinity: place.vicinity,
      address_components: place.address_components,
      plus_code: place.plus_code,
      business_status: place.business_status,
      editorial_summary: (place as any)?.editorial_summary,
    };
    
    console.log('🗺️ Final place object (SHOULD MATCH SEARCH FORMAT):', {
      name: newPlace.name,
      rating: newPlace.rating,
      types: newPlace.types,
      user_ratings_total: newPlace.user_ratings_total
    });
    
    console.log('🗺️ Calling handlePlaceSelect with processed place');
    handlePlaceSelect(newPlace);
  };

  const generateDays = () => {
    if (!tripData) return [];
    
    const trip = tripData;
    
    // Handle different date formats from backend
    let startDate: Date;
    let endDate: Date;
    
    try {
      // Frontend uses camelCase, backend uses snake_case
      const startDateStr = trip.startDate || (trip as any).start_date;
      const endDateStr = trip.endDate || (trip as any).end_date;
      
      startDate = new Date(startDateStr);
      endDate = new Date(endDateStr);
      
      // If invalid dates, try parsing as YYYY-MM-DD
      if (isNaN(startDate.getTime())) {
        startDate = new Date(startDateStr + 'T00:00:00');
      }
      if (isNaN(endDate.getTime())) {
        endDate = new Date(endDateStr + 'T00:00:00');
      }
      
      // Fallback to duration if dates still invalid
      if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
        startDate = new Date();
        endDate = new Date();
        const duration = (trip as any).duration || 7;
        endDate.setDate(startDate.getDate() + duration - 1);
      }
    } catch (error) {
      console.error('Date parsing error:', error);
      // Fallback dates
      startDate = new Date();
      endDate = new Date();
      const duration = (trip as any).duration || 7;
      endDate.setDate(startDate.getDate() + duration - 1);
    }
    
    const dayCount = Math.max(1, differenceInDays(endDate, startDate) + 1);
    
    return Array.from({ length: dayCount }, (_, index) => ({
      date: addDays(startDate, index),
      dayNumber: index + 1,
    }));
  };

  const handleDropToDay = (place: Place, dayNumber: number) => {
    const newItineraryItem: ItineraryItem = {
      id: `${place.place_id}_${dayNumber}_${Date.now()}`,
      day: dayNumber,
      time: '09:00',
      title: place.name,
      description: place.formatted_address,
      location: {
        name: place.name,
        address: place.formatted_address,
        coordinates: safeExtractPlaceCoordinates(place),
      },
      duration: 60, // Default 1 hour
      type: 'activity',
      place: place, // Preserve the full place data including rating and types
    };

    setItinerary(prev => [...prev, newItineraryItem]);
  };

  const handleRemoveFromItinerary = (itemId: string) => {
    setItinerary(prev => prev.filter(item => item.id !== itemId));
  };

  const handleUpdateItineraryItem = (itemId: string, updates: Partial<ItineraryItem>) => {
    console.log('🔄 handleUpdateItineraryItem called:', itemId, updates);
    
    try {
      // Validate inputs
      if (!itemId || typeof itemId !== 'string') {
        console.error('❌ Invalid itemId:', itemId);
        toast.error('Invalid item ID');
        return;
      }

      if (!updates || typeof updates !== 'object') {
        console.error('❌ Invalid updates object:', updates);
        toast.error('Invalid update data');
        return;
      }

      // Find the current item before update
      const currentItem = itinerary.find(item => item.id === itemId);
      if (!currentItem) {
        console.error('❌ Item not found:', itemId);
        toast.error('Item not found in itinerary');
        return;
      }
      
      console.log('📋 Current item before update:', currentItem);
      
      // Validate and sanitize updates
      const sanitizedUpdates: Partial<ItineraryItem> = {};
      
      // Handle time update
      if (updates.time !== undefined) {
        if (typeof updates.time === 'string' && updates.time.match(/^\d{2}:\d{2}$/)) {
          sanitizedUpdates.time = updates.time;
        } else {
          console.warn('⚠️ Invalid time format, keeping original:', updates.time);
          sanitizedUpdates.time = currentItem.time;
        }
      }
      
      // Handle duration update with validation
      if (updates.duration !== undefined) {
        const durationValue = updates.duration;
        let validDuration: number;
        
        if (typeof durationValue === 'number' && !isNaN(durationValue) && durationValue > 0) {
          validDuration = Math.max(15, Math.min(1440, Math.round(durationValue))); // 15 min to 24 hours
        } else if (typeof durationValue === 'string') {
          const parsed = parseInt(durationValue, 10);
          validDuration = !isNaN(parsed) && parsed > 0 ? Math.max(15, Math.min(1440, parsed)) : 60;
        } else {
          validDuration = 60; // Default fallback
        }
        
        sanitizedUpdates.duration = validDuration;
        console.log('✅ Validated duration:', validDuration, 'from original:', durationValue);
      }
      
      // Handle notes update
      if (updates.notes !== undefined) {
        sanitizedUpdates.notes = typeof updates.notes === 'string' ? updates.notes : '';
      }
      
      // Handle userRating update
      if (updates.userRating !== undefined) {
        const rating = updates.userRating;
        if (typeof rating === 'number' && rating >= 0 && rating <= 5) {
          sanitizedUpdates.userRating = Math.round(rating);
        } else {
          console.warn('⚠️ Invalid rating, ignoring:', rating);
        }
      }
      
      // Handle title update
      if (updates.title !== undefined) {
        sanitizedUpdates.title = typeof updates.title === 'string' ? updates.title : '';
      }
      
      // Handle description update
      if (updates.description !== undefined) {
        sanitizedUpdates.description = typeof updates.description === 'string' ? updates.description : '';
      }
      
      // Handle type update
      if (updates.type !== undefined) {
        sanitizedUpdates.type = updates.type;
      }
      
      // Handle busInfo update
      if (updates.busInfo !== undefined) {
        sanitizedUpdates.busInfo = updates.busInfo;
      }
      
      // Handle trainInfo update
      if (updates.trainInfo !== undefined) {
        sanitizedUpdates.trainInfo = updates.trainInfo;
      }
      
      // Handle flightInfo update
      if (updates.flightInfo !== undefined) {
        sanitizedUpdates.flightInfo = updates.flightInfo;
      }
      
      // Handle hotelInfo update
      if (updates.hotelInfo !== undefined) {
        sanitizedUpdates.hotelInfo = updates.hotelInfo;
      }
      
      // Handle place update
      if (updates.place !== undefined) {
        sanitizedUpdates.place = updates.place;
      }
      
      // Handle day update (for moving items between days)
      if (updates.day !== undefined) {
        if (typeof updates.day === 'number' && updates.day >= 1) {
          sanitizedUpdates.day = updates.day;
        } else {
          console.warn('⚠️ Invalid day number, keeping original:', updates.day);
        }
      }
      
      console.log('🔧 Sanitized updates:', sanitizedUpdates);
      
      // Update local state immediately for responsive UI
      const updatedItinerary = itinerary.map(item => 
        item.id === itemId ? { ...item, ...sanitizedUpdates } : item
      );
      
      const updatedItem = updatedItinerary.find(item => item.id === itemId);
      console.log('📝 Updated item after merge:', updatedItem);
      console.log('🎯 Specifically userRating:', updatedItem?.userRating);
      console.log('⏱️ Specifically duration:', updatedItem?.duration);
      
      setItinerary(updatedItinerary);

      // Transform and save to database
      const transformedItinerary = updatedItinerary.map((item, index) => {
        try {
          const transformed = {
            _id: item.id || `item_${index}`,
            day: typeof item.day === 'number' ? item.day : 1,
            date: item.date || new Date().toISOString(),
            start_time: item.time || '09:00',
            custom_title: item.title || 'Activity',
            description: item.description || '',
            estimated_duration: typeof item.duration === 'number' ? item.duration : 60,
            type: item.type || 'activity',
            notes: item.notes || '',
            userRating: typeof item.userRating === 'number' ? item.userRating : undefined,
            // Include flight info if present
            ...(item.flightInfo && { flightInfo: item.flightInfo }),
            // Include bus info if present
            ...(item.busInfo && { busInfo: item.busInfo }),
            // Include train info if present
            ...(item.trainInfo && { trainInfo: item.trainInfo }),
            // Include hotel info if present
            ...(item.hotelInfo && { hotelInfo: item.hotelInfo }),
            // Include place info if present - PRESERVE ALL PLACE DATA
            ...(item.place && { 
              place: {
                ...item.place,
                // Ensure critical fields are preserved
                rating: item.place.rating && item.place.rating > 0 ? item.place.rating : undefined,
                types: Array.isArray(item.place.types) ? item.place.types : [],
                user_ratings_total: item.place.user_ratings_total || undefined,
                place_id: item.place.place_id || item.place.placeId || `place_${index}`
              }
            })
          };
          
          return transformed;
        } catch (transformError) {
          console.error('❌ Error transforming item:', item, transformError);
          // Return a minimal valid item to prevent complete failure
          return {
            _id: item.id || `item_${index}`,
            day: 1,
            date: new Date().toISOString(),
            start_time: '09:00',
            custom_title: 'Activity',
            description: '',
            estimated_duration: 60,
            type: 'activity',
            notes: '',
            userRating: undefined
          };
        }
      });
      
      const transformedItem = transformedItinerary.find(item => item._id === itemId);
      console.log('🚀 Transformed item for DB:', transformedItem);
      console.log('💾 DB userRating:', transformedItem?.userRating);
      console.log('💾 DB duration:', transformedItem?.estimated_duration);
      
      // Validate transformed data before sending
      if (!Array.isArray(transformedItinerary) || transformedItinerary.length === 0) {
        throw new Error('Invalid transformed itinerary data');
      }
      
      updateItineraryMutation.mutate(transformedItinerary);

      // Show success message for specific updates
      if (sanitizedUpdates.userRating !== undefined) {
        toast.success(`Wish level set to ${sanitizedUpdates.userRating} heart${sanitizedUpdates.userRating > 1 ? 's' : ''}!`);
      } else if (sanitizedUpdates.duration !== undefined) {
        toast.success('Duration updated successfully!');
      }
      
    } catch (error) {
      console.error('❌ Error in handleUpdateItineraryItem:', error);
      toast.error('Failed to update item. Please try again.');
      
      // Log additional debug info
      console.error('Debug info:', {
        itemId,
        updates,
        itineraryLength: itinerary.length,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  };

  const handleMoveItineraryItem = (itemId: string, newDay: number) => {
    setItinerary(prev => prev.map(item =>
      item.id === itemId ? { ...item, day: newDay } : item
    ));
  };

  // ---- AI health check ----
  const runHealthCheck = async (dayNumber: number) => {
    if (!id) return;
    closeGapPanel();
    closeRainPlan();
    closeTripCheck();
    closeDayRoute();
    const requestId = ++healthRequestRef.current;
    const dayItems = itinerary.filter(item => item.day === dayNumber);
    setHealthCheck({ day: dayNumber, status: 'loading' });
    setHealthResolutions({});
    setHealthFocus(null);
    try {
      const result = await healthCheckService.checkDay(id, dayNumber, dayItems);
      if (requestId !== healthRequestRef.current) return; // a newer check was started
      setHealthCheck({ day: dayNumber, status: 'done', result, signature: daySignature(itinerary, dayNumber) });
    } catch (error: any) {
      if (requestId !== healthRequestRef.current) return;
      const message = error?.code === 'ECONNABORTED'
        ? '檢查逾時，請稍後再試。'
        : error?.response?.data?.detail || '健檢失敗，請稍後再試。';
      setHealthCheck({ day: dayNumber, status: 'error', error: typeof message === 'string' ? message : '健檢失敗，請稍後再試。' });
    }
  };

  const closeHealthCheck = () => {
    healthRequestRef.current++;
    setHealthCheck(null);
    setHealthResolutions({});
    setHealthFocus(null);
  };

  const handleApplyHealthAction = (issue: HealthCheckIssue, action: HealthCheckAction) => {
    if (!healthCheck) return;
    const previousItinerary = itinerary;
    const previousResolutions = healthResolutions;
    const previousSignature = healthCheck.signature;
    const next = applyHealthAction(itinerary, action);
    setItinerary(next);
    setHealthResolutions({ ...healthResolutions, [issue.id]: 'applied' });
    setHealthCheck({ ...healthCheck, signature: daySignature(next, healthCheck.day) });
    setHealthFocus(null);
    toast((t) => (
      <span className="flex items-center gap-3 text-sm">
        已套用：{action.label}
        <button
          className="px-2 py-0.5 border border-gray-300 rounded text-gray-700 hover:bg-gray-50"
          onClick={() => {
            setItinerary(previousItinerary);
            setHealthResolutions(previousResolutions);
            setHealthCheck(current => (current ? { ...current, signature: previousSignature } : current));
            toast.dismiss(t.id);
          }}
        >
          復原
        </button>
      </span>
    ), { duration: 6000 });
  };

  const handleIgnoreHealthIssue = (issue: HealthCheckIssue) => {
    setHealthResolutions(prev => ({ ...prev, [issue.id]: 'ignored' }));
    setHealthFocus(null);
  };

  const handleFocusHealthIssue = (issue: HealthCheckIssue) => {
    setHealthFocus({ issueId: issue.id, itemId: issue.item_ids[0] || null });
  };

  const openHealthIssuesByItem = (() => {
    const map: Record<string, HealthCheckIssue[]> = {};
    if (healthCheck?.status !== 'done' || !healthCheck.result) return map;
    healthCheck.result.issues
      .filter(issue => !healthResolutions[issue.id])
      .forEach(issue => issue.item_ids.forEach(itemId => { (map[itemId] = map[itemId] || []).push(issue); }));
    return map;
  })();

  const isHealthCheckStale = !!healthCheck && healthCheck.status === 'done'
    && healthCheck.signature !== daySignature(itinerary, healthCheck.day);

  // Map overlay for the checked day: numbered stops in time order, route lines, severity rings
  const healthOverlay = useMemo<HealthOverlay | undefined>(() => {
    if (!healthCheck || healthCheck.status !== 'done' || !healthCheck.result) return undefined;
    const toMinutes = (t?: string) => {
      const m = /^(\d{1,2}):(\d{2})/.exec(t || '');
      return m ? Number(m[1]) * 60 + Number(m[2]) : null;
    };
    const ringBySeverity: Record<string, string> = { error: '#dc2626', warning: '#f59e0b', info: '#1d4ed8' };
    const severityRank: Record<string, number> = { error: 0, warning: 1, info: 2 };
    const openIssues = healthCheck.result.issues.filter(issue => !healthResolutions[issue.id]);
    const backtrackIds = new Set(openIssues.filter(i => i.type === 'backtrack').flatMap(i => i.item_ids));

    const stops = itinerary
      .filter(item => item.day === healthCheck.day && item.type !== 'accommodation'
        && !['flight', 'bus', 'train'].includes(item.type) && toMinutes(item.time) !== null)
      .map(item => ({ item, coords: item.location?.coordinates || item.place?.coordinates }))
      .filter(({ coords }) => coords && typeof coords.lat === 'number' && typeof coords.lng === 'number')
      .sort((a, b) => (toMinutes(a.item.time) as number) - (toMinutes(b.item.time) as number));

    const segments = stops.slice(1).map(({ item, coords }, index) => {
      const prev = stops[index];
      const travel = healthCheck.result!.travel.find(t => t.from_item_id === prev.item.id && t.to_item_id === item.id);
      const gap = (toMinutes(item.time) as number) - ((toMinutes(prev.item.time) as number) + (prev.item.duration || 0));
      const tooTight = !!travel && travel.minutes > gap;
      const zigzag = backtrackIds.has(item.id) || backtrackIds.has(prev.item.id);
      return {
        from: { lat: prev.coords!.lat, lng: prev.coords!.lng },
        to: { lat: coords!.lat, lng: coords!.lng },
        color: tooTight ? '#dc2626' : zigzag ? '#f59e0b' : '#3b82f6',
        dashed: !tooTight && zigzag,
      };
    });

    return {
      fitKey: `${healthCheck.day}-${healthCheck.result.date}`,
      stops: stops.map(({ item, coords }, index) => {
        const worst = openIssues
          .filter(issue => issue.item_ids.includes(item.id))
          .sort((a, b) => severityRank[a.severity] - severityRank[b.severity])[0];
        return {
          id: item.id,
          position: { lat: coords!.lat, lng: coords!.lng },
          label: String(index + 1),
          title: `${index + 1}. ${item.title}${worst ? `（${worst.badge}）` : ''}`,
          ringColor: worst ? ringBySeverity[worst.severity] : undefined,
          highlighted: healthFocus?.itemId === item.id,
        };
      }),
      segments,
      onStopClick: (itemId: string) => {
        const issue = openIssues.find(i => i.item_ids.includes(itemId));
        setHealthFocus({ issueId: issue?.id || '', itemId });
      },
    };
  }, [healthCheck, healthResolutions, healthFocus, itinerary]);

  // ---- AI gap suggestions ----
  const runGapSuggestions = async (gap: ItineraryGap, category: GapCategory) => {
    if (!id) return;
    const requestId = ++gapRequestRef.current;
    const signature = daySignature(itinerary, gap.day);
    const cacheKey = `${gap.key}|${gap.start}-${gap.end}|${category}|${signature}|${selectedPlaces.length}`;
    const cached = gapCacheRef.current[cacheKey];
    if (cached) {
      setGapPanel({ gap, category, status: 'done', result: cached, signature });
      return;
    }
    setGapPanel({ gap, category, status: 'loading' });
    try {
      const result = await gapSuggestionService.suggest(id, gap, itinerary, category, selectedPlaces);
      if (requestId !== gapRequestRef.current) return; // a newer request was started
      gapCacheRef.current[cacheKey] = result;
      setGapPanel({ gap, category, status: 'done', result, signature });
    } catch (error: any) {
      if (requestId !== gapRequestRef.current) return;
      const message = error?.code === 'ECONNABORTED'
        ? '推薦逾時，請稍後再試。'
        : error?.response?.data?.detail || '推薦失敗，請稍後再試。';
      setGapPanel({ gap, category, status: 'error', error: typeof message === 'string' ? message : '推薦失敗，請稍後再試。' });
    }
  };

  const openGapPanel = (gap: ItineraryGap) => {
    if (healthCheck) closeHealthCheck();
    if (rainPlan) closeRainPlan();
    if (tripCheck) closeTripCheck();
    if (dayRoute) closeDayRoute();
    setGapAddedPlaceIds([]);
    setGapFocusPlaceId(null);
    runGapSuggestions(gap, 'all');
  };

  const closeGapPanel = () => {
    gapRequestRef.current++;
    setGapPanel(null);
    setGapAddedPlaceIds([]);
    setGapFocusPlaceId(null);
  };

  // Re-run for the same slot with the current itinerary (the gap may have shrunk after adding a place)
  const rerunGapSuggestions = (category?: GapCategory) => {
    if (!gapPanel) return;
    const old = gapPanel.gap;
    const gaps = findGaps(itinerary, old.day);
    const current = gaps.find(g => g.key === old.key)
      || (old.endOfDay
        ? gaps.find(g => g.endOfDay)
        : gaps.find(g => !g.endOfDay && (g.afterItemId === old.afterItemId || g.beforeItemId === old.beforeItemId)));
    setGapFocusPlaceId(null);
    if (!current) {
      setGapPanel({ ...gapPanel, category: category || gapPanel.category, status: 'error', error: '這段空檔已經排滿了，沒有足夠的時間再加行程。' });
      return;
    }
    runGapSuggestions(current, category || gapPanel.category);
  };

  const handleAddGapSuggestion = (suggestion: GapSuggestion) => {
    if (!gapPanel) return;
    const previousItinerary = itinerary;
    const previousAdded = gapAddedPlaceIds;
    setItinerary([...itinerary, suggestionToItem(suggestion, gapPanel.gap.day)]);
    setGapAddedPlaceIds([...gapAddedPlaceIds, suggestion.place_id]);
    toast((t) => (
      <span className="flex items-center gap-3 text-sm">
        已加入：{suggestion.start} {suggestion.name}
        <button
          className="px-2 py-0.5 border border-gray-300 rounded text-gray-700 hover:bg-gray-50"
          onClick={() => {
            setItinerary(previousItinerary);
            setGapAddedPlaceIds(previousAdded);
            toast.dismiss(t.id);
          }}
        >
          復原
        </button>
      </span>
    ), { duration: 6000 });
  };

  const isGapPanelStale = !!gapPanel && gapPanel.status === 'done'
    && gapPanel.signature !== daySignature(itinerary, gapPanel.gap.day);

  // Map overlay for gap suggestions: the items before/after the slot and lettered suggestions
  const gapOverlay = useMemo<HealthOverlay | undefined>(() => {
    if (!gapPanel || gapPanel.status !== 'done' || !gapPanel.result?.suggestions.length) return undefined;
    const coordsOf = (itemId: string) => {
      const item = itinerary.find(i => i.id === itemId);
      const c = item?.location?.coordinates || item?.place?.coordinates;
      return item && c && typeof c.lat === 'number' && typeof c.lng === 'number'
        ? { item, position: { lat: c.lat, lng: c.lng } }
        : null;
    };
    const before = coordsOf(gapPanel.gap.afterItemId);
    const after = gapPanel.gap.beforeItemId ? coordsOf(gapPanel.gap.beforeItemId) : null;
    const suggestions = gapPanel.result.suggestions;
    const focused = suggestions.find(s => s.place_id === gapFocusPlaceId) || suggestions[0];
    const focusedPos = { lat: focused.lat, lng: focused.lng };

    const stops: HealthOverlay['stops'] = [];
    if (before) stops.push({ id: before.item.id, position: before.position, label: '前', title: `前一站：${before.item.title}` });
    if (after) stops.push({
      id: after.item.id,
      position: after.position,
      label: gapPanel.gap.endOfDay ? '宿' : '後',
      title: `${gapPanel.gap.endOfDay ? '回飯店' : '下一站'}：${after.item.title}`,
    });
    suggestions.forEach((s, index) => stops.push({
      id: s.place_id,
      position: { lat: s.lat, lng: s.lng },
      label: String.fromCharCode(65 + index),
      title: `${String.fromCharCode(65 + index)}. ${s.name}（${s.start}）`,
      ringColor: gapAddedPlaceIds.includes(s.place_id) ? '#16a34a' : undefined,
      highlighted: s.place_id === focused.place_id,
    }));

    const segments: HealthOverlay['segments'] = [];
    if (before) segments.push({ from: before.position, to: focusedPos, color: '#3b82f6', dashed: true });
    if (after) segments.push({ from: focusedPos, to: after.position, color: '#3b82f6', dashed: true });

    return {
      fitKey: `gap-${gapPanel.gap.key}-${gapPanel.category}-${suggestions.map(s => s.place_id).join(',')}`,
      stops,
      segments,
      onStopClick: (stopId: string) => {
        if (suggestions.some(s => s.place_id === stopId)) setGapFocusPlaceId(stopId);
      },
    };
  }, [gapPanel, gapFocusPlaceId, gapAddedPlaceIds, itinerary]);

  // ---- AI rain plan ----
  const runRainPlan = async (dayNumber: number) => {
    if (!id) return;
    if (healthCheck) closeHealthCheck();
    if (gapPanel) closeGapPanel();
    if (tripCheck) closeTripCheck();
    if (dayRoute) closeDayRoute();
    const requestId = ++rainRequestRef.current;
    setRainPlan({ day: dayNumber, status: 'loading' });
    setRainSwapped({});
    setRainFocusItemId(null);
    try {
      const result = await rainPlanService.plan(id, dayNumber, itinerary);
      if (requestId !== rainRequestRef.current) return; // a newer request was started
      setRainPlan({ day: dayNumber, status: 'done', result, signature: daySignature(itinerary, dayNumber) });
    } catch (error: any) {
      if (requestId !== rainRequestRef.current) return;
      const message = error?.code === 'ECONNABORTED'
        ? '產生逾時，請稍後再試。'
        : error?.response?.data?.detail || '雨天備案產生失敗，請稍後再試。';
      setRainPlan({ day: dayNumber, status: 'error', error: typeof message === 'string' ? message : '雨天備案產生失敗，請稍後再試。' });
    }
  };

  const closeRainPlan = () => {
    rainRequestRef.current++;
    setRainPlan(null);
    setRainSwapped({});
    setRainFocusItemId(null);
  };

  const handleSwapRainAlternative = (plan: RainItemPlan, alt: RainAlternative) => {
    const previousItinerary = itinerary;
    const previousSwapped = rainSwapped;
    setItinerary(applyRainAlternative(itinerary, plan.item_id, alt));
    setRainSwapped({ ...rainSwapped, [plan.item_id]: alt.name });
    toast((t) => (
      <span className="flex items-center gap-3 text-sm">
        {plan.title} 已換成 {alt.name}
        <button
          className="px-2 py-0.5 border border-gray-300 rounded text-gray-700 hover:bg-gray-50"
          onClick={() => {
            setItinerary(previousItinerary);
            setRainSwapped(previousSwapped);
            toast.dismiss(t.id);
          }}
        >
          復原
        </button>
      </span>
    ), { duration: 6000 });
  };

  const isRainPlanStale = !!rainPlan && rainPlan.status === 'done'
    && rainPlan.signature !== daySignature(itinerary, rainPlan.day);

  // Map overlay for the rain plan: the day's stops (outdoor ones ringed) and the focused item's alternatives
  const rainOverlay = useMemo<HealthOverlay | undefined>(() => {
    if (!rainPlan || rainPlan.status !== 'done' || !rainPlan.result) return undefined;
    const plans = rainPlan.result.items;
    const planById: Record<string, RainItemPlan> = {};
    plans.forEach(p => { planById[p.item_id] = p; });
    const dayStops = itinerary
      .filter(item => item.day === rainPlan.day && planById[item.id])
      .map(item => ({ item, c: item.location?.coordinates || item.place?.coordinates }))
      .filter(({ c }) => c && typeof c.lat === 'number' && typeof c.lng === 'number')
      .sort((a, b) => (a.item.time || '').localeCompare(b.item.time || ''));
    if (!dayStops.length) return undefined;

    const affectedIds = plans.filter(p => (p.exposure === 'outdoor' || p.exposure === 'partly') && !rainSwapped[p.item_id]).map(p => p.item_id);
    const focusId = rainFocusItemId || affectedIds.find(itemId => planById[itemId].alternatives.length) || null;
    const focused = dayStops.find(s => s.item.id === focusId);
    const alternatives = focused && !rainSwapped[focused.item.id] ? planById[focused.item.id].alternatives : [];

    const stops: HealthOverlay['stops'] = dayStops.map(({ item, c }, index) => ({
      id: item.id,
      position: { lat: c!.lat, lng: c!.lng },
      label: String(index + 1),
      title: `${index + 1}. ${item.title}`,
      ringColor: affectedIds.includes(item.id) ? '#f59e0b' : undefined,
      highlighted: item.id === focusId,
    }));
    alternatives.forEach((alt, index) => stops.push({
      id: `rain-${alt.place_id}`,
      position: { lat: alt.lat, lng: alt.lng },
      label: String.fromCharCode(65 + index),
      title: `${String.fromCharCode(65 + index)}. ${alt.name}（雨天備案）`,
    }));
    const segments: HealthOverlay['segments'] = focused
      ? alternatives.map(alt => ({ from: { lat: focused.c!.lat, lng: focused.c!.lng }, to: { lat: alt.lat, lng: alt.lng }, color: '#3b82f6', dashed: true }))
      : [];

    return {
      fitKey: `rain-${rainPlan.day}-${rainPlan.result.date}`,
      stops,
      segments,
      onStopClick: (stopId: string) => {
        if (planById[stopId]) setRainFocusItemId(stopId);
      },
    };
  }, [rainPlan, rainSwapped, rainFocusItemId, itinerary]);

  // ---- Suggested route for one day ----
  const runDayRoute = async (dayNumber: number, lockedItemIds?: string[]) => {
    if (!id) return;
    if (healthCheck) closeHealthCheck();
    if (gapPanel) closeGapPanel();
    if (rainPlan) closeRainPlan();
    if (tripCheck) closeTripCheck();
    const requestId = ++routeRequestRef.current;
    setDayRoute({ day: dayNumber, status: 'loading', lockedItemIds });
    setRouteView('suggested');
    try {
      const result = await dayRouteService.plan(id, dayNumber, itinerary, lockedItemIds);
      if (requestId !== routeRequestRef.current) return; // a newer request was started
      setDayRoute({ day: dayNumber, status: 'done', result, signature: daySignature(itinerary, dayNumber) });
    } catch (error: any) {
      if (requestId !== routeRequestRef.current) return;
      const message = error?.code === 'ECONNABORTED'
        ? '產生逾時，請稍後再試。'
        : error?.response?.data?.detail || '建議路徑產生失敗，請稍後再試。';
      setDayRoute({ day: dayNumber, status: 'error', lockedItemIds, error: typeof message === 'string' ? message : '建議路徑產生失敗，請稍後再試。' });
    }
  };

  const closeDayRoute = () => {
    routeRequestRef.current++;
    setDayRoute(null);
  };

  const handleApplyDayRoute = () => {
    if (!dayRoute?.result?.suggested) return;
    const previousItinerary = itinerary;
    const previous = dayRoute;
    const next = applyHealthAction(itinerary, { label: '套用建議順序', kind: 'reorder', payload: { times: dayRoute.result.times }, primary: true });
    setItinerary(next);
    setDayRoute({ ...dayRoute, applied: true, signature: daySignature(next, dayRoute.day) });
    toast((t) => (
      <span className="flex items-center gap-3 text-sm">
        已套用 Day {previous.day} 的建議順序
        <button
          className="px-2 py-0.5 border border-gray-300 rounded text-gray-700 hover:bg-gray-50"
          onClick={() => {
            setItinerary(previousItinerary);
            setDayRoute(current => (current ? { ...current, applied: false, signature: previous.signature } : current));
            toast.dismiss(t.id);
          }}
        >
          復原
        </button>
      </span>
    ), { duration: 6000 });
  };

  const isDayRouteStale = !!dayRoute && dayRoute.status === 'done'
    && dayRoute.signature !== daySignature(itinerary, dayRoute.day);

  // Map overlay: the day's stops numbered in the shown order, hotels, and the route along roads where known
  const routeOverlay = useMemo<HealthOverlay | undefined>(() => {
    const result = dayRoute?.status === 'done' ? dayRoute.result : undefined;
    if (!result) return undefined;
    const plan = routeView === 'suggested' && result.suggested ? result.suggested : result.current;
    const where: Record<string, { lat: number; lng: number }> = {};
    const stops: HealthOverlay['stops'] = [];
    [result.start_point, result.end_point].forEach((h) => {
      if (h && !where[h.id]) {
        where[h.id] = { lat: h.lat, lng: h.lng };
        stops.push({ id: h.id, position: where[h.id], label: 'H', title: h.title, ringColor: '#9333ea' });
      }
    });
    let n = 0;
    plan.stops.forEach((s) => {
      if (s.lat == null || s.lng == null) return;
      n += 1;
      where[s.item_id] = { lat: s.lat, lng: s.lng };
      stops.push({ id: s.item_id, position: where[s.item_id], label: String(n), title: `${n}. ${s.time} ${s.title}` });
    });
    const suggestedView = plan === result.suggested;
    const segments: HealthOverlay['segments'] = plan.legs
      .filter((leg) => where[leg.from_id] && where[leg.to_id])
      .map((leg) => ({
        from: where[leg.from_id],
        to: where[leg.to_id],
        color: suggestedView ? '#2563eb' : '#6b7280',
        dashed: !leg.polyline,
        path: leg.polyline ? decodePolyline(leg.polyline) : undefined,
      }));
    return { fitKey: `route-${result.day}-${routeView}-${plan.stops.map(s => s.item_id).join(',')}`, stops, segments };
  }, [dayRoute, routeView]);

  // ---- Whole-trip check (by city) ----
  const runTripCheck = async () => {
    if (!id) return;
    if (healthCheck) closeHealthCheck();
    if (gapPanel) closeGapPanel();
    if (rainPlan) closeRainPlan();
    if (dayRoute) closeDayRoute();
    const requestId = ++tripRequestRef.current;
    setTripCheck({ status: 'loading' });
    setTripResolutions({});
    setTripFocus(null);
    try {
      const result = await tripCheckService.checkTrip(id, itinerary);
      if (requestId !== tripRequestRef.current) return; // a newer check was started
      setTripCheck({ status: 'done', result, signature: tripSignature(itinerary) });
    } catch (error: any) {
      if (requestId !== tripRequestRef.current) return;
      const message = error?.code === 'ECONNABORTED'
        ? '檢查逾時，請稍後再試。'
        : error?.response?.data?.detail || '整趟健檢失敗，請稍後再試。';
      setTripCheck({ status: 'error', error: typeof message === 'string' ? message : '整趟健檢失敗，請稍後再試。' });
    }
  };

  const closeTripCheck = () => {
    tripRequestRef.current++;
    setTripCheck(null);
    setTripResolutions({});
    setTripFocus(null);
  };

  const handleApplyTripAction = (issue: HealthCheckIssue, action: HealthCheckAction) => {
    if (!tripCheck) return;
    const previousItinerary = itinerary;
    const previousResolutions = tripResolutions;
    const previousSignature = tripCheck.signature;
    const next = applyHealthAction(itinerary, action);
    setItinerary(next);
    setTripResolutions({ ...tripResolutions, [issue.id]: 'applied' });
    setTripCheck({ ...tripCheck, signature: tripSignature(next) });
    toast((t) => (
      <span className="flex items-center gap-3 text-sm">
        已套用：{action.label}
        <button
          className="px-2 py-0.5 border border-gray-300 rounded text-gray-700 hover:bg-gray-50"
          onClick={() => {
            setItinerary(previousItinerary);
            setTripResolutions(previousResolutions);
            setTripCheck(current => (current ? { ...current, signature: previousSignature } : current));
            toast.dismiss(t.id);
          }}
        >
          復原
        </button>
      </span>
    ), { duration: 6000 });
  };

  const handleFocusTripIssue = (issue: HealthCheckIssue) => {
    const day = (issue as TripIssue).day || null;
    setTripFocus({ issueId: issue.id, day, itemId: issue.item_ids[0] || null });
    if (day) {
      setSelectedDay(day);   // jump the itinerary to that day
      setShowAllDays(false);
    }
  };

  const openTripIssuesByItem = (() => {
    const map: Record<string, HealthCheckIssue[]> = {};
    if (tripCheck?.status !== 'done' || !tripCheck.result) return map;
    [...tripCheck.result.cities.flatMap(c => c.issues), ...tripCheck.result.connections]
      .filter(issue => !tripResolutions[issue.id])
      .forEach(issue => issue.item_ids.forEach(itemId => { (map[itemId] = map[itemId] || []).push(issue); }));
    return map;
  })();

  const isTripCheckStale = !!tripCheck && tripCheck.status === 'done' && tripCheck.signature !== tripSignature(itinerary);

  // Map overlay for the trip check: the focused (or first flagged) day's stops, ringed by their worst open issue
  const tripOverlay = useMemo<HealthOverlay | undefined>(() => {
    if (!tripCheck || tripCheck.status !== 'done' || !tripCheck.result) return undefined;
    const openIssues = [...tripCheck.result.cities.flatMap(c => c.issues), ...tripCheck.result.connections]
      .filter(i => !tripResolutions[i.id]);
    const day = tripFocus?.day || openIssues.find(i => i.day)?.day || tripCheck.result.cities[0]?.days[0];
    if (!day) return undefined;
    const ringBySeverity: Record<string, string> = { error: '#dc2626', warning: '#f59e0b', info: '#1d4ed8' };
    const rank: Record<string, number> = { error: 0, warning: 1, info: 2 };
    const stops = itinerary
      .filter(item => item.day === day && item.type !== 'accommodation' && !['flight', 'bus', 'train'].includes(item.type))
      .map(item => ({ item, c: item.location?.coordinates || item.place?.coordinates }))
      .filter(({ c }) => c && typeof c.lat === 'number' && typeof c.lng === 'number')
      .sort((a, b) => (a.item.time || '').localeCompare(b.item.time || ''));
    if (!stops.length) return undefined;
    return {
      fitKey: `trip-${day}`,
      stops: stops.map(({ item, c }, index) => {
        const worst = openIssues.filter(i => i.item_ids.includes(item.id)).sort((a, b) => rank[a.severity] - rank[b.severity])[0];
        return {
          id: item.id,
          position: { lat: c!.lat, lng: c!.lng },
          label: String(index + 1),
          title: `Day ${day} · ${index + 1}. ${item.title}${worst ? `（${worst.badge}）` : ''}`,
          ringColor: worst ? ringBySeverity[worst.severity] : undefined,
          highlighted: tripFocus?.itemId === item.id,
        };
      }),
      segments: stops.slice(1).map(({ c }, index) => ({
        from: { lat: stops[index].c!.lat, lng: stops[index].c!.lng },
        to: { lat: c!.lat, lng: c!.lng },
        color: '#3b82f6',
      })),
      onStopClick: (itemId: string) => {
        const issue = openIssues.find(i => i.item_ids.includes(itemId));
        setTripFocus({ issueId: issue?.id || '', day, itemId });
      },
    };
  }, [tripCheck, tripResolutions, tripFocus, itinerary]);

  const handleUpdateDayNotes = async (day: number, notes: string) => {
    if (!tripData || !id) return;
    
    try {
      const updatedDayNotes = [...(tripData.dayNotes || [])];
      const existingIndex = updatedDayNotes.findIndex(d => d.day === day);
      
      if (existingIndex >= 0) {
        updatedDayNotes[existingIndex] = { day, date: '', notes };
      } else {
        updatedDayNotes.push({ day, date: '', notes });
      }

      console.log('Updating day notes:', { day, notes, updatedDayNotes });
      
      // Optimistically update the cache immediately
      queryClient.setQueryData(['trip', id], (oldData: any) => {
        if (!oldData) return oldData;
        return { ...oldData, dayNotes: updatedDayNotes };
      });
      
      // Save to backend using the correct trip ID
      const result = await tripsService.updateTrip(id, { dayNotes: updatedDayNotes });
      console.log('Day notes update result:', result);
      
      toast.success('Day notes updated!');
    } catch (error) {
      console.error('Error updating day notes:', error);
      // Revert optimistic update on error
      queryClient.invalidateQueries(['trip', id]);
      toast.error('Failed to update day notes');
    }
  };

  // Handle adding a bus to the itinerary
  const handleAddBus = (busInfo: BusInfo) => {
    const tripStartDate = tripData?.startDate || new Date().toISOString();
    
    // Use arrival date for day calculation
    const arrivalDate = busInfo.arrival.date;
    const dayNumber = calculateDayNumber(arrivalDate, tripStartDate);
    
    console.log('🚌 Bus day calculation:', {
      busNumber: `${busInfo.company} ${busInfo.busNumber}`,
      departureDate: busInfo.departure.date,
      arrivalDate: busInfo.arrival.date,
      tripStartDate,
      calculatedDay: dayNumber
    });
    
    // Create new bus item
    const newBusItem: ItineraryItem = {
      id: `bus_${Date.now()}`,
      day: dayNumber,
      time: busInfo.arrival.time, // Use arrival time for sorting
      title: `${busInfo.company} ${busInfo.busNumber}`,
      description: `${busInfo.departure.city} → ${busInfo.arrival.city}`,
      location: {
        name: `${busInfo.arrival.station || busInfo.arrival.city} - Arrival`,
        address: busInfo.arrival.station || busInfo.arrival.city,
        coordinates: undefined,
      },
      duration: parseDurationText(busInfo.duration) || 120,
      type: 'bus',
      busInfo: busInfo,
      // Add proper place data with bus type for persistence
      place: {
        name: `${busInfo.company} ${busInfo.busNumber}`,
        address: `${busInfo.departure.city} → ${busInfo.arrival.city}`,
        coordinates: undefined,
        place_id: `bus_${Date.now()}`,
        types: ['bus'],
        rating: 0,
        photos: []
      },
      notes: `Bus from ${busInfo.departure.city} to ${busInfo.arrival.city}${busInfo.bookingReference ? ` (Confirmation: ${busInfo.bookingReference})` : ''}`
    };
    
    // Add to itinerary
    setItinerary(prev => [...prev, newBusItem]);
    
    // Close modal and show success message
    setShowBusModal(false);
    toast.success(`Bus ${busInfo.company} ${busInfo.busNumber} added to Day ${dayNumber}`);
  };

  const handleAddTrain = (trainInfo: TrainInfo) => {
    const tripStartDate = tripData?.startDate || new Date().toISOString();
    const arrivalDate = trainInfo.arrival.date;
    const dayNumber = calculateDayNumber(arrivalDate, tripStartDate);
    
    const newTrainItem: ItineraryItem = {
      id: `train_${Date.now()}`,
      day: dayNumber,
      time: trainInfo.arrival.time,
      title: `${trainInfo.company} ${trainInfo.trainNumber}`,
      description: `${trainInfo.departure.city} → ${trainInfo.arrival.city}`,
      location: {
        name: `${trainInfo.arrival.station || trainInfo.arrival.city} - Arrival`,
        address: trainInfo.arrival.station || trainInfo.arrival.city,
        coordinates: undefined,
      },
      duration: parseDurationText(trainInfo.duration) || 60,
      type: 'train',
      trainInfo: trainInfo,
      place: {
        name: `${trainInfo.company} ${trainInfo.trainNumber}`,
        address: `${trainInfo.departure.city} → ${trainInfo.arrival.city}`,
        coordinates: undefined,
        place_id: `train_${Date.now()}`,
        types: ['train'],
        rating: 0,
        photos: []
      },
      notes: `Train from ${trainInfo.departure.city} to ${trainInfo.arrival.city}${trainInfo.bookingReference ? ` (Ref: ${trainInfo.bookingReference})` : ''}`
    };
    
    setItinerary(prev => [...prev, newTrainItem]);
    setShowTrainModal(false);
    toast.success(`Train ${trainInfo.company} ${trainInfo.trainNumber} added to Day ${dayNumber}`);
  };

  // Unified handleAddFlight function to work with both ItineraryDay and FlightForm
  const handleAddFlight = (
    dayNumberOrFlightInfo: number | any,
    flightInfoOrTime?: any | string,
    time?: string | number
  ) => {
    let newFlightItem: ItineraryItem;
    
    if (typeof dayNumberOrFlightInfo === 'number') {
      // Old signature: (dayNumber: number, flightInfo: any, time: string) - from ItineraryDay
      const dayNumber = dayNumberOrFlightInfo;
      const flightInfo = flightInfoOrTime as any;
      const flightTime = time as string;
      
      newFlightItem = {
        id: `flight_${dayNumber}_${Date.now()}`,
        day: dayNumber,
        time: flightTime,
        title: `${flightInfo.airline} ${flightInfo.flightNumber}`,
        description: `${flightInfo.departure.airportCode} → ${flightInfo.arrival.airportCode}`,
        location: {
          name: `${flightInfo.departure.airport} to ${flightInfo.arrival.airport}`,
          address: `${flightInfo.departure.airportCode} → ${flightInfo.arrival.airportCode}`,
          coordinates: undefined,
        },
        duration: parseDurationText(flightInfo.duration) || 120,
        type: 'flight',
        flightInfo: flightInfo,
        notes: flightInfo.bookingReference ? `Booking: ${flightInfo.bookingReference}` : '',
      };
    } else {
      // New signature: (flightInfo: any, notes?: string, cost?: number) - from FlightForm
      const flightInfo = dayNumberOrFlightInfo;
      const flightNotes = typeof flightInfoOrTime === 'string' ? flightInfoOrTime : '';
      const flightCost = typeof time === 'number' ? time : undefined;
      const tripStartDate = tripData?.startDate || new Date().toISOString();
      
      // Use arrival date for day calculation (since trip starts in arrival country)
      const arrivalDate = flightInfo.arrival.date;
      const dayNumber = calculateDayNumber(arrivalDate, tripStartDate);
      
      console.log('✈️ Flight day calculation:', {
        flightNumber: `${flightInfo.airline} ${flightInfo.flightNumber}`,
        departureDate: flightInfo.departure.date,
        arrivalDate: flightInfo.arrival.date,
        tripStartDate,
        calculatedDay: dayNumber
      });
      
      // Ensure airport codes and names are properly set
      const departureDisplay = flightInfo.departure.airportCode || flightInfo.departure.airport || 'Unknown';
      const arrivalDisplay = flightInfo.arrival.airportCode || flightInfo.arrival.airport || 'Unknown';
      
      newFlightItem = {
        id: `flight_${Date.now()}`,
        day: dayNumber,
        time: flightInfo.arrival.time, // Use arrival time for sorting
        title: `${flightInfo.airline} ${flightInfo.flightNumber}`,
        description: `${departureDisplay} → ${arrivalDisplay}`,
        location: {
          name: `${flightInfo.arrival.airport} - Arrival`,
          address: flightInfo.arrival.airport,
          coordinates: undefined,
        },
        duration: parseDurationText(flightInfo.duration) || 120,
        type: 'flight',
        flightInfo: {
          airline: flightInfo.airline,
          flightNumber: flightInfo.flightNumber,
          departure: {
            airport: flightInfo.departure.airport || '',
            airportCode: flightInfo.departure.airportCode || '', // ✅ Fixed: was using .airport
            date: flightInfo.departure.date, // ✅ Save departure date
            time: flightInfo.departure.time
          },
          arrival: {
            airport: flightInfo.arrival.airport || '',
            airportCode: flightInfo.arrival.airportCode || '', // ✅ Fixed: was using .airport
            date: flightInfo.arrival.date, // ✅ Save arrival date
            time: flightInfo.arrival.time
          },
          duration: flightInfo.duration,
          aircraft: flightInfo.aircraft,
          bookingReference: flightInfo.bookingReference
        },
        notes: flightNotes || `Flight from ${departureDisplay} to ${arrivalDisplay}${flightInfo.bookingReference ? ` (Confirmation: ${flightInfo.bookingReference})` : ''}`,
        cost: flightCost,
      };
      
      setShowFlightModal(false);
      toast.success(`Flight ${flightInfo.airline} ${flightInfo.flightNumber} added to Day ${dayNumber}`);
    }

    setItinerary(prev => [...prev, newFlightItem]);
    
    if (typeof dayNumberOrFlightInfo === 'number') {
      toast.success('Flight added to itinerary!');
    }
  };

  const handleSaveItinerary = () => {
    if (!tripData) {
      toast.error('Trip data not available');
      return;
    }

    if (!id) {
      toast.error('Trip ID is missing');
      console.error('❌ Trip ID is missing:', { id, tripData });
      return;
    }

    console.log('🔍 Save itinerary debug:', {
      tripId: id,
      tripData: tripData,
      itineraryLength: itinerary.length
    });

    // Transform the itinerary to match backend schema
    const transformedItinerary = itinerary.map((item, index) => {
      // Calculate the actual date based on trip start date and day number
      const tripStartDateValue = tripData?.startDate;
      console.log('🔍 Trip start date value:', tripStartDateValue);
      
      const tripStartDate = safeParseDate(tripStartDateValue);
      console.log('🔍 Parsed trip start date:', tripStartDate, 'isValid:', !isNaN(tripStartDate.getTime()));
      
      // Add comprehensive debugging
      console.log('🔍 Timezone debugging:', {
        tripStartDateValue,
        tripStartDateParsed: tripStartDate.toISOString(),
        tripStartDateLocal: tripStartDate.toString(),
        userTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        timezoneOffset: new Date().getTimezoneOffset()
      });
      
      const itemDate = addDaysToDate(tripStartDate, item.day - 1);
      const combinedDateTime = combineDateAndTime(itemDate, item.time);
      
      console.log('🔍 Save calculation debug:', {
        itemId: item.id,
        itemDay: item.day,
        itemTime: item.time,
        tripStartDate: tripStartDate.toISOString(),
        calculatedDate: itemDate.toISOString(),
        combinedDateTime: combinedDateTime.toISOString(),
        dayOffset: item.day - 1
      });

      // Handle flight items differently
      if (item.type === 'flight' && item.flightInfo) {
        console.log('🔍 Saving flight item:', {
          itemId: item.id,
          title: item.title,
          hasFlightInfo: !!item.flightInfo,
          flightInfo: item.flightInfo
        });
        
        // For flights, use the arrival date/time from flightInfo instead of combineDateAndTime
        const arrivalDate = item.flightInfo.arrival.date;
        const arrivalTime = item.flightInfo.arrival.time;
        const flightDateTime = new Date(`${arrivalDate}T${arrivalTime}:00.000Z`);
        
        return {
          place: {
            name: item.title,
            address: item.description || '',
            coordinates: {}, // Use empty object instead of null
            place_id: item.id,
            types: ['flight'],
            rating: 0,
            photos: [] // Add missing photos field
          },
          date: flightDateTime.toISOString(),
          day: item.day, // ✅ FIXED: Preserve original day number
          start_time: item.time,
          end_time: item.time,
          estimated_duration: item.duration || 120,
          notes: item.notes || '',
          userRating: item.userRating,
          order: index,
          is_custom: true,
          custom_title: item.title,
          custom_description: item.description || '',
          // Store flight info for backend
          flightInfo: item.flightInfo
        };
      }

      // Handle bus items differently
      if (item.type === 'bus' && item.busInfo) {
        console.log('🔍 Saving bus item:', {
          itemId: item.id,
          title: item.title,
          hasBusInfo: !!item.busInfo,
          busInfo: item.busInfo
        });
        
        // For buses, use the arrival date/time from busInfo instead of combineDateAndTime
        const arrivalDate = item.busInfo.arrival.date;
        const arrivalTime = item.busInfo.arrival.time;
        const busDateTime = new Date(`${arrivalDate}T${arrivalTime}:00.000Z`);
        
        return {
          place: {
            name: item.title,
            address: item.description || '',
            coordinates: {}, // Use empty object instead of null
            place_id: item.id,
            types: ['bus'],
            rating: 0,
            photos: [] // Add missing photos field
          },
          date: busDateTime.toISOString(),
          day: item.day, // ✅ FIXED: Preserve original day number
          start_time: item.time,
          end_time: item.time,
          estimated_duration: item.duration || 120,
          notes: item.notes || '',
          userRating: item.userRating,
          order: index,
          is_custom: true,
          custom_title: item.title,
          custom_description: item.description || '',
          // Store bus info for backend
          busInfo: item.busInfo
        };
      }

      // Handle train items differently
      if (item.type === 'train' && item.trainInfo) {
        const arrivalDate = item.trainInfo.arrival.date;
        const arrivalTime = item.trainInfo.arrival.time;
        const trainDateTime = new Date(`${arrivalDate}T${arrivalTime}:00.000Z`);
        
        return {
          place: {
            name: item.title,
            address: item.description || '',
            coordinates: {},
            place_id: item.id,
            types: ['train'],
            rating: 0,
            photos: []
          },
          date: trainDateTime.toISOString(),
          day: item.day,
          start_time: item.time,
          end_time: item.time,
          estimated_duration: item.duration || 120,
          notes: item.notes || '',
          userRating: item.userRating,
          order: index,
          is_custom: true,
          custom_title: item.title,
          custom_description: item.description || '',
          trainInfo: item.trainInfo
        };
      }

      // Handle accommodation items differently
      if (item.type === 'accommodation' && item.hotelInfo) {
        console.log('🔍 Saving accommodation item:', {
          itemId: item.id,
          title: item.title,
          hasHotelInfo: !!item.hotelInfo,
          hotelInfo: item.hotelInfo
        });
        
        return {
          place: {
            name: item.title,
            address: (item.hotelInfo as any)?.address || item.description || '',
            coordinates: (item.hotelInfo as any)?.coordinates || {},
            place_id: (item.hotelInfo as any)?.place_id || item.id,
            types: ['lodging', 'establishment'],
            rating: (item.hotelInfo as any)?.rating && (item.hotelInfo as any).rating > 0 ? (item.hotelInfo as any).rating : undefined,
            user_ratings_total: (item.hotelInfo as any)?.user_ratings_total && (item.hotelInfo as any).user_ratings_total > 0 ? (item.hotelInfo as any).user_ratings_total : undefined,
            photos: (item.hotelInfo as any)?.photos || []
          },
          date: combinedDateTime.toISOString(),
          day: item.day,
          start_time: item.time,
          end_time: item.time,
          estimated_duration: item.duration || 1440, // 24 hours for hotel stays
          notes: item.notes || '',
          userRating: item.userRating,
          order: index,
          is_custom: true,
          custom_title: item.title,
          custom_description: item.description || '',
          // Store hotel info for backend
          hotelInfo: item.hotelInfo,
          type: 'accommodation' // ✅ PRESERVE: Keep accommodation type
        };
      }

      // Handle regular activity items
      return {
        place: item.place ? {
          // ✅ PRESERVE: Use original place data with ratings and types
          ...item.place,
          // Ensure required fields are present
          name: item.place.name || item.title,
          address: item.place.formatted_address || item.place.address || item.description || item.location?.address || '',
          coordinates: safeExtractPlaceCoordinates(item.place) || (item.location?.coordinates || {}),
          place_id: item.place.place_id || item.place.placeId || item.id,
          types: item.place.types || [],
          rating: item.place.rating && item.place.rating > 0 ? item.place.rating : undefined,
          user_ratings_total: item.place.user_ratings_total && item.place.user_ratings_total > 0 ? item.place.user_ratings_total : undefined,
          photos: item.place.photos || []
        } : {
          // Fallback for items without place data
          name: item.title,
          address: item.description || item.location?.address || '',
          coordinates: item.location?.coordinates || {},
          place_id: item.id,
          types: [],
          rating: 0,
          photos: []
        },
        date: combinedDateTime.toISOString(),
        day: item.day, // ✅ FIXED: Preserve original day number
        start_time: item.time,
        end_time: item.time, // Could calculate based on duration
        estimated_duration: item.duration || 60,
        notes: item.notes || '',
        userRating: item.userRating,
        order: index,
        is_custom: true,
        custom_title: item.title,
        custom_description: item.description || ''
      };
    }).filter(item => item !== null); // Remove any null items from validation failures

    // Check if we have any valid items to save
    if (transformedItinerary.length === 0) {
      toast.error('No valid itinerary items to save');
      return;
    }

    console.log('🔄 Saving transformed itinerary:', transformedItinerary);
    updateItineraryMutation.mutate(transformedItinerary);
  };

  // Collaborative Editing Functions
  const initializeCollaborativeMode = () => {
    // TODO: Replace with actual WebSocket connection when backend is ready
    console.log('Initializing collaborative mode for trip:', id);
    
    // Mock collaborative users
    const mockCollaborators = [
      {
        id: 'user1',
        name: 'Alice Johnson',
        email: 'alice@example.com',
        color: '#3B82F6', // blue
        lastSeen: new Date(),
      },
      {
        id: 'user2', 
        name: 'Bob Smith',
        email: 'bob@example.com',
        color: '#10B981', // green
        lastSeen: new Date(Date.now() - 30000), // 30 seconds ago
      }
    ];
    
    setActiveCollaborators(mockCollaborators);
    setIsCollaborativeMode(true);
    toast.success('Collaborative mode enabled');
  };

  const handleCollaborativeEdit = (itemId: string, updates: Partial<ItineraryItem>) => {
    // Mark as pending change for real-time sync
    setPendingChanges(prev => [...prev, itemId]);
    
    // Update local state immediately for responsive UI
    handleUpdateItineraryItem(itemId, updates);
    
    // TODO: Send change to other collaborators via WebSocket
    console.log('Broadcasting change:', { itemId, updates });
    
    // Simulate network delay and remove from pending
    setTimeout(() => {
      setPendingChanges(prev => prev.filter(id => id !== itemId));
      setLastSyncTime(new Date());
    }, 500);
  };

  const handleCollaboratorCursorMove = (collaboratorId: string, itemId?: string) => {
    setActiveCollaborators(prev => prev.map(collab => 
      collab.id === collaboratorId 
        ? { ...collab, currentlyEditing: itemId, lastSeen: new Date() }
        : collab
    ));
  };

  const getCollaboratorEditingItem = (itemId: string) => {
    return activeCollaborators.find(collab => collab.currentlyEditing === itemId);
  };

  // Initialize collaborative mode on component mount
  useEffect(() => {
    if (tripData && !isCollaborativeMode) {
      // Auto-enable collaborative mode if trip has collaborators
      // TODO: Check actual collaborator status from backend
      const hasCollaborators = Math.random() > 0.5; // Mock condition
      if (hasCollaborators) {
        initializeCollaborativeMode();
      }
    }
  }, [tripData, isCollaborativeMode]);

  // Hotel Stay Functions
  // Utility function for consistent day calculation
  const calculateDayNumber = (itemDate: string, tripStartDate: string): number => {
    try {
      // Use date strings directly and create UTC dates to avoid timezone issues
      const tripStartStr = tripStartDate.split('T')[0]; // Get YYYY-MM-DD part
      const itemDateStr = itemDate.split('T')[0]; // Get YYYY-MM-DD part
      
      // Create UTC dates to avoid timezone shifts
      const tripStart = new Date(tripStartStr + 'T00:00:00.000Z');
      const itemDay = new Date(itemDateStr + 'T00:00:00.000Z');
      
      // Calculate the difference in days
      const timeDiff = itemDay.getTime() - tripStart.getTime();
      const daysDiff = Math.floor(timeDiff / (1000 * 60 * 60 * 24));
      
      // Use the date-based calculation, minimum Day 1
      return Math.max(1, daysDiff + 1);
    } catch (error) {
      console.error('Error calculating day number:', error);
      return 1;
    }
  };

  const handleAddHotel = (hotelInfo: any) => {
    const tripStartDate = tripData?.startDate || new Date().toISOString();
    
    // Use consistent day calculation
    const startDay = calculateDayNumber(hotelInfo.checkInDate, tripStartDate);
    const endDay = calculateDayNumber(hotelInfo.checkOutDate, tripStartDate);
    
    console.log('🏨 Hotel day calculation:', {
      hotelName: hotelInfo.name,
      checkInDate: hotelInfo.checkInDate,
      checkOutDate: hotelInfo.checkOutDate,
      tripStartDate,
      startDay,
      endDay
    });
    
    const newHotelStay = {
      id: `hotel_${Date.now()}`,
      hotelInfo,
      startDay,
      endDay
    };
    
    setHotelStays(prev => [...prev, newHotelStay]);
    
    // Add hotel items to itinerary for each day
    const hotelItems: any[] = [];
    for (let day = startDay; day <= endDay; day++) {
      const isFirstDay = day === startDay;
      const isLastDay = day === endDay;
      
      // Calculate the actual date for this day using UTC-safe function
      const tripStart = safeParseDate(tripStartDate);
      const dayDate = addDaysToDate(tripStart, day - 1);
      const dayDateStr = dayDate.toISOString().split('T')[0];
      
      hotelItems.push({
        id: `${newHotelStay.id}_day_${day}`,
        day,
        date: dayDateStr, // Add the actual date
        time: isFirstDay ? (hotelInfo.checkInTime || '15:00') : isLastDay ? (hotelInfo.checkOutTime || '11:00') : '00:00', // Use custom times or defaults
        title: hotelInfo.name,
        description: hotelInfo.address, // Store clean address only
        hotelStatus: isFirstDay ? 'Check-in' : isLastDay ? 'Check-out' : 'Stay', // Store status separately
        type: 'accommodation',
        // Remove duration for hotel stays since check-in/check-out times are more relevant
        hotelInfo,
        location: {
          name: hotelInfo.name,
          address: hotelInfo.address,
          coordinates: hotelInfo.coordinates
        },
        // ✅ ADD: Include place data with rating and types for hotel cards
        place: {
          name: hotelInfo.name,
          address: hotelInfo.address,
          formatted_address: hotelInfo.address,
          place_id: hotelInfo.place_id || `hotel_${hotelInfo.name.replace(/\s+/g, '_')}`,
          types: ['lodging', 'establishment'], // Standard hotel types
          rating: hotelInfo.rating && hotelInfo.rating > 0 ? hotelInfo.rating : undefined,
          user_ratings_total: hotelInfo.user_ratings_total && hotelInfo.user_ratings_total > 0 ? hotelInfo.user_ratings_total : undefined,
          photos: hotelInfo.photos || [],
          geometry: hotelInfo.coordinates ? {
            location: {
              lat: () => hotelInfo.coordinates.lat,
              lng: () => hotelInfo.coordinates.lng
            }
          } : undefined
        },
        notes: hotelInfo.notes || '', // Use actual user notes from hotel form
      });
    }
    
    setItinerary(prev => [...prev, ...hotelItems]);
    setShowHotelModal(false);
    toast.success(`Hotel stay added for ${endDay - startDay + 1} day${endDay - startDay + 1 !== 1 ? 's' : ''}`);
  };

  const handleRemoveHotel = (hotelStayId: string) => {
    // Remove hotel stay from state
    setHotelStays(prev => prev.filter(stay => stay.id !== hotelStayId));
    
    // Remove all related itinerary items
    setItinerary(prev => prev.filter(item => !item.id.startsWith(hotelStayId)));
    
    toast.success('Hotel stay removed');
  };

  const handleEditHotel = (hotelStayId: string) => {
    // First try to find in existing hotel stays
    let hotelStay = hotelStays.find(stay => stay.id === hotelStayId);
    
    // If not found, try to reconstruct from itinerary directly
    if (!hotelStay) {
      const hotelItems = itinerary.filter(item => 
        (item.type === 'accommodation' || item.hotelInfo) && 
        item.id.startsWith(hotelStayId)
      );
      
      if (hotelItems.length > 0) {
        const firstItem = hotelItems[0];
        const days = hotelItems.map(item => item.day).sort((a, b) => a - b);
        
        // Create comprehensive hotelInfo from available data
        const hotelInfo = {
          // Use existing hotelInfo as base, then fill in missing fields
          ...firstItem.hotelInfo,
          name: firstItem.hotelInfo?.name || firstItem.title || firstItem.place?.name || 'Hotel',
          address: firstItem.hotelInfo?.address || firstItem.description || firstItem.place?.formatted_address || (firstItem.place as any)?.address || '',
          checkInDate: firstItem.hotelInfo?.checkInDate || '',
          checkOutDate: firstItem.hotelInfo?.checkOutDate || '',
          checkInTime: (firstItem.hotelInfo as any)?.checkInTime || '15:00',
          checkOutTime: (firstItem.hotelInfo as any)?.checkOutTime || '11:00',
          nights: (firstItem.hotelInfo as any)?.nights || (days.length > 1 ? days.length - 1 : 1),
          roomType: (firstItem.hotelInfo as any)?.roomType || '',
          confirmationNumber: (firstItem.hotelInfo as any)?.confirmationNumber || '',
          phone: (firstItem.hotelInfo as any)?.phone || (firstItem.place as any)?.formatted_phone_number || '',
          rating: (firstItem.hotelInfo?.rating && firstItem.hotelInfo.rating > 0) ? firstItem.hotelInfo.rating : (firstItem.place?.rating && firstItem.place.rating > 0) ? firstItem.place.rating : undefined,
          pricePerNight: (firstItem.hotelInfo as any)?.pricePerNight || '',
          totalPrice: (firstItem.hotelInfo as any)?.totalPrice || '',
          notes: (firstItem.hotelInfo as any)?.notes || firstItem.notes || '',
          coordinates: firstItem.hotelInfo?.coordinates || safeExtractPlaceCoordinates(firstItem.place)
        };
        
        hotelStay = {
          id: hotelStayId,
          hotelInfo: hotelInfo,
          startDay: Math.min(...days),
          endDay: Math.max(...days)
        };
      }
    }
    
    if (hotelStay) {
      setEditingHotel(hotelStay);
      setShowHotelEditModal(true);
    } else {
      toast.error('Unable to edit hotel. Please try refreshing the page.');
    }
  };

  // Rebuild hotel stays from itinerary when component loads
  useEffect(() => {
    if (itinerary.length > 0) {
      // More flexible filtering - check for accommodation type OR hotelInfo presence
      const hotelItems = itinerary.filter(item =>
        item.type === 'accommodation' || !!item.hotelInfo
      );
      
      const hotelStaysMap = new Map<string, any>();
      
      hotelItems.forEach(item => {
        // Extract hotel stay ID from item ID (format: hotelStayId_day_X)
        const hotelStayId = item.id.includes('_day_') ? item.id.split('_day_')[0] : item.id;
        
        if (!hotelStaysMap.has(hotelStayId)) {
          // Find all items for this hotel stay to determine start and end days
          const relatedItems = hotelItems.filter(i => 
            i.id.startsWith(hotelStayId) || i.id === hotelStayId
          );
          const days = relatedItems.map(i => i.day).sort((a, b) => a - b);
          
          // Create comprehensive hotelInfo with all available data
          const hotelInfo = {
            // Use existing hotelInfo as base, then fill in missing fields
            ...item.hotelInfo,
            name: item.hotelInfo?.name || item.title || item.place?.name || 'Hotel',
            address: item.hotelInfo?.address || item.description || item.place?.formatted_address || (item.place as any)?.address || '',
            checkInDate: item.hotelInfo?.checkInDate || '',
            checkOutDate: item.hotelInfo?.checkOutDate || '',
            checkInTime: (item.hotelInfo as any)?.checkInTime || '15:00',
            checkOutTime: (item.hotelInfo as any)?.checkOutTime || '11:00',
            nights: (item.hotelInfo as any)?.nights || (days.length > 1 ? days.length - 1 : 1),
            roomType: (item.hotelInfo as any)?.roomType || '',
            confirmationNumber: (item.hotelInfo as any)?.confirmationNumber || '',
            phone: (item.hotelInfo as any)?.phone || (item.place as any)?.formatted_phone_number || '',
            rating: (item.hotelInfo?.rating && item.hotelInfo.rating > 0) ? item.hotelInfo.rating : (item.place?.rating && item.place.rating > 0) ? item.place.rating : undefined,
            pricePerNight: (item.hotelInfo as any)?.pricePerNight || '',
            totalPrice: (item.hotelInfo as any)?.totalPrice || '',
            notes: (item.hotelInfo as any)?.notes || item.notes || '',
            coordinates: item.hotelInfo?.coordinates || safeExtractPlaceCoordinates(item.place)
          };
          
          hotelStaysMap.set(hotelStayId, {
            id: hotelStayId,
            hotelInfo: hotelInfo,
            startDay: Math.min(...days),
            endDay: Math.max(...days)
          });
        }
      });
      
      const reconstructedHotelStays = Array.from(hotelStaysMap.values());
      
      // Always update hotel stays to ensure they're current
      setHotelStays(reconstructedHotelStays);
    } else {
      // Clear hotel stays if no itinerary
      setHotelStays([]);
    }
  }, [itinerary]); // Only depend on itinerary, not hotelStays to avoid infinite loops

  const handleUpdateHotel = (updatedHotelInfo: any) => {
    if (!editingHotel) return;

    const tripStartDate = tripData?.startDate || new Date().toISOString();
    
    // Calculate new day numbers
    const newStartDay = calculateDayNumber(updatedHotelInfo.checkInDate, tripStartDate);
    const newEndDay = calculateDayNumber(updatedHotelInfo.checkOutDate, tripStartDate);
    
    console.log('🏨 Hotel update calculation:', {
      hotelName: updatedHotelInfo.name,
      oldStartDay: editingHotel.startDay,
      oldEndDay: editingHotel.endDay,
      newStartDay,
      newEndDay
    });

    // Remove old hotel items from itinerary
    setItinerary(prev => prev.filter(item => !item.id.startsWith(editingHotel.id)));
    
    // Update hotel stay
    const updatedHotelStay = {
      ...editingHotel,
      hotelInfo: updatedHotelInfo,
      startDay: newStartDay,
      endDay: newEndDay
    };
    
    setHotelStays(prev => prev.map(stay => 
      stay.id === editingHotel.id ? updatedHotelStay : stay
    ));

    // Add new hotel items to itinerary
    const hotelItems: any[] = [];
    for (let day = newStartDay; day <= newEndDay; day++) {
      const isFirstDay = day === newStartDay;
      const isLastDay = day === newEndDay;
      
      // Calculate the actual date for this day
      const tripStart = safeParseDate(tripStartDate);
      const dayDate = addDaysToDate(tripStart, day - 1);
      const dayDateStr = dayDate.toISOString().split('T')[0];
      
      hotelItems.push({
        id: `${updatedHotelStay.id}_day_${day}`,
        day,
        date: dayDateStr,
        time: isFirstDay ? (updatedHotelInfo.checkInTime || '15:00') : isLastDay ? (updatedHotelInfo.checkOutTime || '11:00') : '00:00', // Use custom times or defaults
        title: updatedHotelInfo.name,
        description: updatedHotelInfo.address, // Store clean address only
        hotelStatus: isFirstDay ? 'Check-in' : isLastDay ? 'Check-out' : 'Stay', // Store status separately
        type: 'accommodation',
        hotelInfo: updatedHotelInfo,
        location: {
          name: updatedHotelInfo.name,
          address: updatedHotelInfo.address,
          coordinates: updatedHotelInfo.coordinates
        },
        // ✅ ADD: Include place data with rating and types for hotel cards
        place: {
          name: updatedHotelInfo.name,
          address: updatedHotelInfo.address,
          formatted_address: updatedHotelInfo.address,
          place_id: updatedHotelInfo.place_id || `hotel_${updatedHotelInfo.name.replace(/\s+/g, '_')}`,
          types: ['lodging', 'establishment'],
          rating: updatedHotelInfo.rating && updatedHotelInfo.rating > 0 ? updatedHotelInfo.rating : undefined,
          user_ratings_total: updatedHotelInfo.user_ratings_total && updatedHotelInfo.user_ratings_total > 0 ? updatedHotelInfo.user_ratings_total : undefined,
          photos: updatedHotelInfo.photos || [],
          geometry: updatedHotelInfo.coordinates ? {
            location: {
              lat: () => updatedHotelInfo.coordinates.lat,
              lng: () => updatedHotelInfo.coordinates.lng
            }
          } : undefined
        },
        notes: updatedHotelInfo.notes || '', // Use actual user notes from hotel form
      });
    }
    
    setItinerary(prev => [...prev, ...hotelItems]);
    setShowHotelEditModal(false);
    setEditingHotel(null);
    toast.success('Hotel stay updated successfully');
  };

  const handleCancelHotelEdit = () => {
    setShowHotelEditModal(false);
    setEditingHotel(null);
  };

  const getHotelForDay = (dayNumber: number) => {
    return hotelStays.find(stay => dayNumber >= stay.startDay && dayNumber <= stay.endDay);
  };

  const getMapMarkers = () => {
    // Add selected places (search results) - default red markers
    const selectedPlaceMarkers = selectedPlaces
      .filter(place => place.geometry?.location)
      .map(place => ({
        position: {
          lat: place.geometry!.location!.lat(),
          lng: place.geometry!.location!.lng(),
        },
        title: place.name,
        address: place.formatted_address,
        rating: place.rating,
        types: place.types,
        markerType: 'default' as const
      }));
    
    // Add existing itinerary items - colored by type
    const itineraryMarkers = itinerary
      .filter(item => item.location?.coordinates || item.place?.coordinates)
      .map(item => {
        const coordinates = item.location?.coordinates || item.place?.coordinates;
        if (!coordinates) return null;
        
        // For flights, we'll let the GoogleMap component handle airport lookup
        // Pass flight info in the title for airport code extraction
        const flightTitle = item.type === 'flight' && item.flightInfo 
          ? `${item.flightInfo.departure.airportCode} → ${item.flightInfo.arrival.airportCode}`
          : item.title || item.place?.name || 'Planned Item';
        
        // Enhanced hotel detection logic
        const isHotelItem = item.type === 'accommodation' || !!item.hotelInfo;
        
        return {
          position: {
            lat: coordinates.lat,
            lng: coordinates.lng,
          },
          title: flightTitle,
          address: item.location?.address || item.place?.formatted_address,
          rating: item.place?.rating,
          types: item.place?.types,
          markerType: item.type === 'flight' ? 'flight' as const : 
                     isHotelItem ? 'hotel' as const : 
                     'activity' as const
        };
      })
      .filter((marker): marker is NonNullable<typeof marker> => marker !== null);
    
    return [...selectedPlaceMarkers, ...itineraryMarkers];
  };

  if (isLoading) {
    return <LoadingSpinner />;
  }

  if (!tripData) {
    return (
      <div className="text-center py-12">
        <p className="text-red-600">Trip not found</p>
      </div>
    );
  }

  const trip = tripData;
  const days = generateDays();

  // Debug logging
  console.log('Trip data:', trip);
  console.log('Generated days:', days);
  console.log('Days count:', days.length);

  return (
    <DndProvider backend={HTML5Backend}>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="mb-6 text-left">
          <button
            onClick={() => navigate(`/trips/${id}`)}
            className="inline-flex items-center text-sm text-gray-500 hover:text-gray-700 mb-4"
          >
            <ArrowLeftIcon className="h-4 w-4 mr-1" />
            Back to Trip
          </button>
          
          {/* Mobile-first responsive header */}
          <div className="flex flex-col space-y-4 lg:flex-row lg:justify-between lg:items-center lg:space-y-0">
            <div className="text-left">
              <h1 className="text-xl sm:text-2xl font-bold text-gray-900">Plan Your Trip</h1>
              <p className="text-sm sm:text-base text-gray-600 truncate">{trip.name} - {trip.destination}</p>
              {(() => {
                const totalCost = itinerary.reduce((sum: number, item: any) => {
                  const itemCost = item.cost || 0;
                  const hotelCost = (item.type === 'accommodation' && item.hotelInfo?.totalPrice) ? item.hotelInfo.totalPrice : 0;
                  return sum + itemCost + hotelCost;
                }, 0);
                return totalCost > 0 ? (
                  <p className="text-sm font-medium text-green-700">
                    Total expenses: ${totalCost.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
                    {trip.totalBudget && trip.totalBudget > 0 && (
                      <span className={`ml-2 ${totalCost > trip.totalBudget ? 'text-red-600' : 'text-gray-500'}`}>
                        / ${trip.totalBudget.toLocaleString()} budget
                      </span>
                    )}
                  </p>
                ) : null;
              })()}
            </div>
            
            {/* Responsive button layout */}
            <div className="flex flex-col space-y-2 sm:flex-row sm:space-y-0 sm:space-x-2 lg:space-x-3">
              {/* Primary action buttons - always visible */}
              <div className="flex flex-col space-y-2 sm:flex-row sm:space-y-0 sm:space-x-2">
                <button
                  onClick={handleSaveItinerary}
                  disabled={updateItineraryMutation.isLoading}
                  className="inline-flex items-center justify-center px-4 py-2 border border-transparent text-sm font-medium rounded-md shadow-sm text-white bg-blue-600 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-50"
                >
                  {updateItineraryMutation.isLoading ? 'Saving...' : 'Save Itinerary'}
                </button>
                
                {!isSharedMode && (
                  <button
                    onClick={() => setShowShareModal(true)}
                    className="inline-flex items-center justify-center px-4 py-2 border border-purple-300 shadow-sm text-sm font-medium rounded-md text-purple-700 bg-purple-50 hover:bg-purple-100 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-purple-500"
                  >
                    <ShareIcon className="h-4 w-4 mr-2" />
                    <span className="hidden sm:inline">Share Trip</span>
                    <span className="sm:hidden">Share</span>
                  </button>
                )}
              </div>
              
              {/* Secondary action buttons - collapsible on mobile */}
              <div className="flex flex-col space-y-2 sm:flex-row sm:space-y-0 sm:space-x-2">
                <button
                  onClick={() => setShowHotelModal(true)}
                  className="inline-flex items-center justify-center px-3 py-2 border border-green-300 shadow-sm text-sm font-medium rounded-md text-green-700 bg-green-50 hover:bg-green-100 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-green-500"
                >
                  <BuildingOfficeIcon className="h-4 w-4 mr-2" />
                  <span className="hidden sm:inline">Add Hotel</span>
                  <span className="sm:hidden">Hotel</span>
                </button>
                
                <button
                  onClick={() => setShowFlightModal(true)}
                  className="inline-flex items-center justify-center px-3 py-2 border border-blue-300 shadow-sm text-sm font-medium rounded-md text-blue-700 bg-blue-50 hover:bg-blue-100 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
                >
                  <svg className="h-4 w-4 mr-2" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
                  </svg>
                  <span className="hidden sm:inline">Add Flight</span>
                  <span className="sm:hidden">Flight</span>
                </button>
                
                <button
                  onClick={() => setShowBusModal(true)}
                  className="inline-flex items-center justify-center px-3 py-2 border border-green-300 shadow-sm text-sm font-medium rounded-md text-green-700 bg-green-50 hover:bg-green-100 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-green-500"
                >
                  <svg className="h-4 w-4 mr-2" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7h8m-8 5h8m-4 5v-5m-8 0H3v9h18v-9h-3m-6 0a4 4 0 110-8 4 4 0 010 8z" />
                  </svg>
                  <span className="hidden sm:inline">Add Bus</span>
                  <span className="sm:hidden">Bus</span>
                </button>

                <button
                  onClick={() => setShowTrainModal(true)}
                  className="inline-flex items-center justify-center px-3 py-2 border border-purple-300 shadow-sm text-sm font-medium rounded-md text-purple-700 bg-purple-50 hover:bg-purple-100 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-purple-500"
                >
                  <svg className="h-5 w-5 mr-2" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 18.75a1.5 1.5 0 01-3 0m3 0a1.5 1.5 0 00-3 0m3 0h6m-9 0H3.375a1.125 1.125 0 01-1.125-1.125V14.25m17.25 4.5a1.5 1.5 0 01-3 0m3 0a1.5 1.5 0 00-3 0m3 0h1.125c.621 0 1.125-.504 1.125-1.125v-9.75m-17.25 0h18m0 0V3.375c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125M6.75 12h10.5" />
                  </svg>
                  <span className="hidden sm:inline">Add Train</span>
                  <span className="sm:hidden">Train</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 lg:gap-6">
          {/* Map View Block - Responsive */}
          <div className="xl:col-span-1">
            <div className="bg-white rounded-lg shadow p-3 sm:p-4 lg:p-6">
              <h2 className="text-base sm:text-lg font-medium text-gray-900 mb-4 flex items-center">
                <MapIcon className="h-4 w-4 sm:h-5 sm:w-5 mr-2 flex-shrink-0" />
                <span className="truncate">Map View</span>
                {tripData && (
                  <span className="ml-2 text-xs sm:text-sm text-gray-500 truncate">
                    - {tripData.destination}
                  </span>
                )}
              </h2>
              
              {/* AI health check panel - temporarily takes the place of the search area; the map stays below */}
              {healthCheck && (
                <div className="mb-4">
                  <TripHealthCheckPanel
                    day={healthCheck.day}
                    status={healthCheck.status}
                    result={healthCheck.result}
                    error={healthCheck.error}
                    resolutions={healthResolutions}
                    isStale={isHealthCheckStale}
                    focusedIssueId={healthFocus?.issueId}
                    onApply={handleApplyHealthAction}
                    onIgnore={handleIgnoreHealthIssue}
                    onFocus={handleFocusHealthIssue}
                    onRerun={() => runHealthCheck(healthCheck.day)}
                    onClose={closeHealthCheck}
                  />
                </div>
              )}

              {/* AI gap suggestions panel - same slot as the health check panel */}
              {gapPanel && !healthCheck && (
                <div className="mb-4">
                  <GapSuggestionPanel
                    gap={gapPanel.gap}
                    afterTitle={itinerary.find(i => i.id === gapPanel.gap.afterItemId)?.title}
                    beforeTitle={itinerary.find(i => i.id === gapPanel.gap.beforeItemId)?.title}
                    category={gapPanel.category}
                    hasWishlist={selectedPlaces.length > 0}
                    status={gapPanel.status}
                    result={gapPanel.result}
                    error={gapPanel.error}
                    isStale={isGapPanelStale}
                    addedPlaceIds={gapAddedPlaceIds}
                    focusedPlaceId={gapFocusPlaceId}
                    onCategoryChange={(category) => rerunGapSuggestions(category)}
                    onAdd={handleAddGapSuggestion}
                    onFocus={(suggestion) => setGapFocusPlaceId(suggestion.place_id)}
                    onRerun={() => rerunGapSuggestions()}
                    onClose={closeGapPanel}
                  />
                </div>
              )}

              {/* AI rain plan panel - same slot as the other AI panels */}
              {rainPlan && !healthCheck && !gapPanel && (
                <div className="mb-4">
                  <RainPlanPanel
                    day={rainPlan.day}
                    status={rainPlan.status}
                    result={rainPlan.result}
                    error={rainPlan.error}
                    isStale={isRainPlanStale}
                    swapped={rainSwapped}
                    focusedItemId={rainFocusItemId}
                    onSwap={handleSwapRainAlternative}
                    onFocus={(plan) => setRainFocusItemId(plan.item_id)}
                    onRerun={() => runRainPlan(rainPlan.day)}
                    onClose={closeRainPlan}
                  />
                </div>
              )}

              {/* Whole-trip check panel - same slot as the other AI panels */}
              {tripCheck && !healthCheck && !gapPanel && !rainPlan && (
                <div className="mb-4">
                  <TripCheckPanel
                    status={tripCheck.status}
                    result={tripCheck.result}
                    error={tripCheck.error}
                    resolutions={tripResolutions}
                    isStale={isTripCheckStale}
                    focusedIssueId={tripFocus?.issueId}
                    onApply={handleApplyTripAction}
                    onIgnore={(issue) => { setTripResolutions(prev => ({ ...prev, [issue.id]: 'ignored' })); setTripFocus(null); }}
                    onFocus={handleFocusTripIssue}
                    onRerun={runTripCheck}
                    onClose={closeTripCheck}
                  />
                </div>
              )}

              {/* Suggested route panel - same slot as the other AI panels */}
              {dayRoute && !healthCheck && !gapPanel && !rainPlan && !tripCheck && (
                <div className="mb-4">
                  <DayRoutePanel
                    key={`${dayRoute.day}-${dayRoute.result?.locked_item_ids.join(',') || ''}`}
                    day={dayRoute.day}
                    status={dayRoute.status}
                    result={dayRoute.result}
                    error={dayRoute.error}
                    isStale={isDayRouteStale}
                    applied={!!dayRoute.applied}
                    view={routeView}
                    onViewChange={setRouteView}
                    onApply={handleApplyDayRoute}
                    onRerun={(locked) => runDayRoute(dayRoute.day, locked ?? dayRoute.result?.locked_item_ids ?? dayRoute.lockedItemIds)}
                    onClose={closeDayRoute}
                  />
                </div>
              )}

              {/* Search Places and Selected Places - responsive layout (kept mounted while an AI panel is open) */}
              <div className={healthCheck || gapPanel || rainPlan || tripCheck || dayRoute ? 'hidden' : 'grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4 mb-4'}>
                {/* Search Places - left side */}
                <div>
                  <h3 className="text-md font-medium text-gray-800 mb-3 text-left">Search Places</h3>
                  <PlacesSearch
                    onPlaceSelect={handlePlaceSelect}
                    placeholder="Search restaurants, attractions, hotels..."
                  />
                </div>
                
                {/* Selected Places - right side */}
                <div>
                  <h3 className="text-md font-medium text-gray-800 mb-3 text-left">
                    Selected Places ({selectedPlaces.length})
                  </h3>
                  <div className="space-y-2 max-h-40 overflow-y-auto">
                    {selectedPlaces.map((place) => (
                      <DraggablePlace
                        key={place.place_id}
                        place={place}
                        onRemove={() => setSelectedPlaces(prev => 
                          prev.filter(p => p.place_id !== place.place_id)
                        )}
                      />
                    ))}
                    {selectedPlaces.length === 0 && (
                      <p className="text-gray-500 text-sm text-left">
                        Search and select places to add them here
                      </p>
                    )}
                  </div>
                </div>
              </div>
              
              {!isMapReady && (
                <div className="w-full h-96 rounded-lg bg-gray-100 flex items-center justify-center mb-4">
                  <div className="text-center">
                    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500 mx-auto mb-2"></div>
                    <p className="text-gray-500">Loading map for {tripData?.destination}...</p>
                  </div>
                </div>
              )}
              <GoogleMap
                center={mapCenter}
                zoom={isMapReady ? 13 : 12}
                onPlaceSelect={handleMapPlaceSelect}
                markers={getMapMarkers()}
                className={`w-full h-96 rounded-lg ${!isMapReady ? 'opacity-50' : ''}`}
                healthOverlay={healthOverlay || gapOverlay || rainOverlay || tripOverlay || routeOverlay}
              />
              
              {/* Map Legend */}
              <div className="mt-3 p-3 bg-gray-50 rounded-lg">
                <h4 className="text-xs font-medium text-gray-700 mb-2 text-left">Map Legend</h4>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="flex items-center">
                    <div className="w-3 h-3 rounded-full bg-blue-500 mr-2"></div>
                    <span className="text-gray-600">Activities</span>
                  </div>
                  <div className="flex items-center">
                    <div className="w-3 h-3 rounded-full bg-purple-500 mr-2"></div>
                    <span className="text-gray-600">Hotels</span>
                  </div>
                  <div className="flex items-center">
                    <div className="w-3 h-3 rounded-full bg-green-500 mr-2"></div>
                    <span className="text-gray-600">Flights</span>
                  </div>
                  <div className="flex items-center">
                    <div className="w-3 h-3 rounded-full bg-red-500 mr-2"></div>
                    <span className="text-gray-600">Search Results</span>
                  </div>
                  {(healthOverlay || (!gapOverlay && !rainOverlay && tripOverlay)) && (
                    <>
                      <div className="flex items-center">
                        <div className="w-3 h-3 rounded-full bg-blue-500 mr-2 ring-2 ring-amber-400"></div>
                        <span className="text-gray-600">健檢發現問題</span>
                      </div>
                      <div className="flex items-center">
                        <div className="w-4 border-t-2 border-dashed border-amber-500 mr-2"></div>
                        <span className="text-gray-600">繞路路段</span>
                      </div>
                    </>
                  )}
                  {routeOverlay && !healthOverlay && !gapOverlay && !rainOverlay && !tripOverlay && (
                    <>
                      <div className="flex items-center">
                        <div className="w-3 h-3 rounded-full bg-blue-500 mr-2 ring-2 ring-purple-500"></div>
                        <span className="text-gray-600">H 住宿</span>
                      </div>
                      <div className="flex items-center">
                        <div className="w-4 border-t-2 border-blue-600 mr-2"></div>
                        <span className="text-gray-600">建議路線（虛線為估計）</span>
                      </div>
                    </>
                  )}
                  {!healthOverlay && !gapOverlay && rainOverlay && (
                    <>
                      <div className="flex items-center">
                        <div className="w-3 h-3 rounded-full bg-blue-500 mr-2 ring-2 ring-amber-400"></div>
                        <span className="text-gray-600">下雨會受影響</span>
                      </div>
                      <div className="flex items-center">
                        <div className="w-4 border-t-2 border-dashed border-blue-500 mr-2"></div>
                        <span className="text-gray-600">室內備案 A/B</span>
                      </div>
                    </>
                  )}
                  {!healthOverlay && gapOverlay && (
                    <>
                      <div className="flex items-center">
                        <div className="w-3 h-3 rounded-full bg-blue-500 mr-2 ring-2 ring-blue-200"></div>
                        <span className="text-gray-600">推薦地點 A/B/C</span>
                      </div>
                      <div className="flex items-center">
                        <div className="w-4 border-t-2 border-dashed border-blue-500 mr-2"></div>
                        <span className="text-gray-600">順路去的路線</span>
                      </div>
                    </>
                  )}
                </div>
              </div>
              
              {isMapReady && (
                <p className="text-xs text-gray-500 mt-2 text-left">
                  📍 Centered on: {tripData?.destination}
                </p>
              )}
            </div>
          </div>

          {/* Right Panel - Itinerary */}
          <div className="xl:col-span-1">
            <div className="bg-white rounded-lg shadow p-3 sm:p-4 lg:p-6">
              <div className="flex items-center justify-between gap-2 mb-4">
                <h2 className="text-base sm:text-lg font-medium text-gray-900 flex items-center">
                  <CalendarIcon className="h-4 w-4 sm:h-5 sm:w-5 mr-2 flex-shrink-0" />
                  Daily Itinerary
                </h2>
                {!isSharedMode && itinerary.length > 0 && (
                  <button
                    onClick={runTripCheck}
                    disabled={tripCheck?.status === 'loading'}
                    className="inline-flex items-center px-2.5 py-1 border border-blue-600 text-blue-700 bg-white text-xs font-medium rounded hover:bg-blue-50 disabled:opacity-50 whitespace-nowrap"
                  >
                    <ShieldCheckIcon className="h-4 w-4 mr-1" />
                    {tripCheck?.status === 'loading' ? '檢查中…' : '整趟健檢（依城市）'}
                  </button>
                )}
              </div>
              
              {/* Timeline Navigation */}
              {days.length > 0 && (
                <div className="mb-4">
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="text-sm font-medium text-gray-700 text-left">Timeline</h3>
                    <button
                      onClick={() => setShowAllDays(!showAllDays)}
                      className="text-xs text-blue-600 hover:text-blue-800 font-medium"
                    >
                      {showAllDays ? 'Show Selected' : 'Show All'}
                    </button>
                  </div>
                  
                  {/* Scrollable Timeline */}
                  <div className="relative">
                    <div className="flex space-x-2 overflow-x-auto pb-2 scrollbar-thin scrollbar-thumb-gray-300 scrollbar-track-gray-100">
                      {days.map((day, index) => (
                        <button
                          key={day.dayNumber}
                          onClick={() => {
                            setSelectedDay(day.dayNumber);
                            setShowAllDays(false);
                            // Center map on hotel for this day
                            centerMapOnDayHotel(day.dayNumber);
                          }}
                          className={`flex-shrink-0 px-3 py-2 rounded-lg text-xs font-medium transition-colors ${
                            selectedDay === day.dayNumber && !showAllDays
                              ? 'bg-blue-600 text-white'
                              : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                          }`}
                        >
                          <div className="text-center">
                            <div className="font-semibold">Day {day.dayNumber}</div>
                            <div className="text-xs opacity-75">
                              {day.date.toLocaleDateString('en-US', { 
                                month: 'short', 
                                day: 'numeric' 
                              })}
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                    
                    {/* Timeline connector line */}
                    <div className="absolute top-1/2 left-0 right-0 h-px bg-gray-200 -z-10"></div>
                  </div>
                </div>
              )}
              
              <div className="space-y-4 max-h-80 lg:max-h-96 overflow-y-auto">
                {days.length === 0 ? (
                  <div className="text-center py-8">
                    <p className="text-gray-500 mb-4">No days generated for this trip</p>
                    <div className="text-xs text-gray-400">
                      <p>Trip dates: {trip.startDate || (trip as any).start_date} to {trip.endDate || (trip as any).end_date}</p>
                      <p>Duration: {(trip as any).duration} days</p>
                    </div>
                  </div>
                ) : (
                  getVisibleDays().map((day) => {
                    const dayItems = itinerary.filter(item => item.day === day.dayNumber);
                    
                    // Calculate hotel status for each hotel item
                    const itemsWithHotelStatus = dayItems.map(item => {
                      // Check if this is an accommodation item (hotel)
                      const isAccommodationItem = item.type === 'accommodation' || !!item.hotelInfo;
                      
                      if (isAccommodationItem) {
                        console.log('🏨 Processing accommodation item:', {
                          itemId: item.id,
                          title: item.title,
                          customTitle: item.customTitle,
                          placeName: item.place?.name,
                          day: item.day,
                          time: item.time
                        });
                        
                        const calculatedHotelStatus = getHotelStatus(item, itinerary);
                        return { ...item, calculatedHotelStatus };
                      }
                      return item;
                    });
                    
                    return (
                      <ItineraryDay
                        key={day.dayNumber}
                        day={day}
                        items={itemsWithHotelStatus}
                        onDrop={(place) => handleDropToDay(place, day.dayNumber)}
                        onRemoveItem={handleRemoveFromItinerary}
                        onUpdateItem={handleUpdateItineraryItem}
                        onMoveItem={handleMoveItineraryItem}
                        onEditHotel={handleEditHotel}
                        formatTime={formatTime}
                        tripStartDate={tripData?.startDate}
                        tripEndDate={tripData?.endDate}
                        dayNotes={(() => {
                          const dayNote = tripData?.dayNotes?.find((d: any) => d.day === day.dayNumber)?.notes;
                          console.log('Passing dayNotes to ItineraryDay:', { dayNumber: day.dayNumber, dayNote, allDayNotes: tripData?.dayNotes });
                          return dayNote;
                        })()}
                        onUpdateDayNotes={handleUpdateDayNotes}
                        // onAddFlight removed - using top-level Add Flight button instead
                        // AI features need the trip id and a login, so they're off on edit-enabled share links
                        onHealthCheck={isSharedMode ? undefined : () => runHealthCheck(day.dayNumber)}
                        healthCheckLoading={healthCheck?.day === day.dayNumber && healthCheck.status === 'loading'}
                        healthCheckDone={healthCheck?.day === day.dayNumber && healthCheck.status === 'done'}
                        healthIssuesByItem={healthCheck?.day === day.dayNumber ? openHealthIssuesByItem : tripCheck ? openTripIssuesByItem : undefined}
                        travelSegments={healthCheck?.day === day.dayNumber ? healthCheck.result?.travel : undefined}
                        focusedItemId={healthCheck?.day === day.dayNumber ? healthFocus?.itemId : tripCheck ? tripFocus?.itemId : null}
                        onFocusIssue={tripCheck && healthCheck?.day !== day.dayNumber ? handleFocusTripIssue : handleFocusHealthIssue}
                        onSuggestGap={isSharedMode ? undefined : openGapPanel}
                        activeGapKey={gapPanel?.gap.day === day.dayNumber ? gapPanel.gap.key : null}
                        onRainPlan={isSharedMode ? undefined : () => runRainPlan(day.dayNumber)}
                        rainPlanLoading={rainPlan?.day === day.dayNumber && rainPlan.status === 'loading'}
                        onDayRoute={isSharedMode ? undefined : () => runDayRoute(day.dayNumber)}
                        dayRouteLoading={dayRoute?.day === day.dayNumber && dayRoute.status === 'loading'}
                      />
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Hotel Modal */}
      {showHotelModal && (
        <div className="fixed inset-0 bg-gray-600 bg-opacity-50 overflow-y-auto h-full w-full z-50">
          <div className="relative top-20 mx-auto p-5 border w-96 shadow-lg rounded-md bg-white">
            <div className="mt-3">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-medium text-gray-900">Add Hotel Stay</h3>
                <button
                  onClick={() => setShowHotelModal(false)}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <XMarkIcon className="h-6 w-6" />
                </button>
              </div>
              
              <HotelFormComponent
                onSubmit={handleAddHotel}
                onCancel={() => setShowHotelModal(false)}
                tripStartDate={tripData?.startDate}
                tripEndDate={tripData?.endDate}
              />
            </div>
          </div>
        </div>
      )}

      {/* Hotel Edit Modal */}
      {showHotelEditModal && editingHotel && (
        <div className="fixed inset-0 bg-gray-600 bg-opacity-50 overflow-y-auto h-full w-full z-50" style={{zIndex: 9999}}>
          <div className="relative top-20 mx-auto p-5 border w-96 shadow-lg rounded-md bg-white">
            <div className="mt-3">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-medium text-gray-900">Edit Hotel Stay</h3>
                <button
                  onClick={handleCancelHotelEdit}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <XMarkIcon className="h-6 w-6" />
                </button>
              </div>
              
              <HotelFormComponent
                initialData={editingHotel?.hotelInfo}
                onSubmit={handleUpdateHotel}
                onCancel={handleCancelHotelEdit}
                tripStartDate={tripData?.startDate}
                tripEndDate={tripData?.endDate}
              />
            </div>
          </div>
        </div>
      )}

      {/* Flight Modal */}
      {showFlightModal && (
        <div className="fixed inset-0 bg-gray-600 bg-opacity-50 overflow-y-auto h-full w-full z-50">
          <div className="relative top-10 mx-auto p-5 border w-[600px] shadow-lg rounded-md bg-white">
            <div className="mt-3">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-medium text-gray-900">Add Flight</h3>
                <button
                  onClick={() => setShowFlightModal(false)}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <XMarkIcon className="h-6 w-6" />
                </button>
              </div>
              
              <FlightForm
                onSave={handleAddFlight}
                onCancel={() => setShowFlightModal(false)}
                tripStartDate={tripData?.startDate}
                tripEndDate={tripData?.endDate}
              />
            </div>
          </div>
        </div>
      )}
      
      {/* Bus Modal */}
      {showBusModal && (
        <div className="fixed inset-0 bg-gray-600 bg-opacity-50 overflow-y-auto h-full w-full z-50">
          <div className="relative top-10 mx-auto p-5 border w-[600px] shadow-lg rounded-md bg-white">
            <div className="mt-3">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-medium text-gray-900">Add Bus</h3>
                <button
                  onClick={() => setShowBusModal(false)}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <XMarkIcon className="h-6 w-6" />
                </button>
              </div>
              
              <BusForm
                onSave={handleAddBus}
                onCancel={() => setShowBusModal(false)}
                tripStartDate={tripData?.startDate}
                tripEndDate={tripData?.endDate}
              />
            </div>
          </div>
        </div>
      )}

      {showTrainModal && (
        <div className="fixed inset-0 bg-gray-600 bg-opacity-50 overflow-y-auto h-full w-full z-50">
          <div className="relative top-10 mx-auto p-5 border w-[600px] shadow-lg rounded-md bg-white">
            <div className="mt-3">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-medium text-gray-900">Add Train</h3>
                <button
                  onClick={() => setShowTrainModal(false)}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <XMarkIcon className="h-6 w-6" />
                </button>
              </div>
              
              <TrainForm
                onSubmit={handleAddTrain}
                onCancel={() => setShowTrainModal(false)}
                tripStartDate={tripData?.startDate}
                tripEndDate={tripData?.endDate}
              />
            </div>
          </div>
        </div>
      )}

      {/* Share Modal */}
      {!isSharedMode && (
        <ShareModal
          isOpen={showShareModal}
          onClose={() => setShowShareModal(false)}
          tripId={id!}
          tripTitle={trip.name}
        />
      )}
    </DndProvider>
  );
};

export default TripPlanningPage;
