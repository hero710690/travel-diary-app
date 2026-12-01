import React, { useState, useEffect } from 'react';
import { useDrop } from 'react-dnd';
import { format } from 'date-fns';
import { ItineraryItem, FlightInfo, BusInfo, TrainInfo } from '../types';
import DraggableItineraryItem from './DraggableItineraryItem';
import FlightCard from './FlightCard';
import BusCard from './BusCard';
import TrainCard from './TrainCard';
import HotelCard from './HotelCard';
import FlightForm from './FlightForm'; // Restored for editing existing flights
import BusForm from './BusForm'; // Added for bus support
import TrainForm from './TrainForm'; // Added for train support
import toast from 'react-hot-toast';
import {
  CloudIcon,
  MapIcon,
  PlusIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from '@heroicons/react/24/outline';
import { HealthCheckIssue, TravelSegment, SEVERITY_STYLES, TRAVEL_MODE_LABELS } from '../services/healthCheck';
import { findGaps, formatGapLength, ItineraryGap } from '../services/gapSuggestions';

interface Place {
  place_id: string;
  name: string;
  formatted_address: string;
}

interface Day {
  date: Date;
  dayNumber: number;
}

interface ItineraryDayProps {
  day: Day;
  items: ItineraryItem[];
  onDrop: (place: Place) => void;
  onRemoveItem: (itemId: string) => void;
  onUpdateItem?: (itemId: string, updates: Partial<ItineraryItem>) => void;
  onMoveItem?: (itemId: string, newDay: number) => void;
  onEditHotel?: (hotelStayId: string) => void;
  formatTime?: (timeString: string) => string;
  tripStartDate?: string;
  tripEndDate?: string;
  dayNotes?: string;
  onUpdateDayNotes?: (day: number, notes: string) => Promise<void>;
  // AI health check (all optional; without them the day renders exactly as before)
  onHealthCheck?: () => void;
  healthCheckLoading?: boolean;
  healthCheckDone?: boolean;
  healthIssuesByItem?: Record<string, HealthCheckIssue[]>;
  travelSegments?: TravelSegment[];
  focusedItemId?: string | null;
  onFocusIssue?: (issue: HealthCheckIssue) => void;
  // AI gap suggestions (optional): free slots get a "這段可以做什麼？" prompt
  onSuggestGap?: (gap: ItineraryGap) => void;
  activeGapKey?: string | null;
  // AI rain plan (optional)
  onRainPlan?: () => void;
  rainPlanLoading?: boolean;
  onDayRoute?: () => void;
  dayRouteLoading?: boolean;
}

const ItineraryDay: React.FC<ItineraryDayProps> = ({ 
  day, 
  items, 
  onDrop, 
  onRemoveItem,
  onUpdateItem,
  onMoveItem,
  onEditHotel,
  formatTime,
  tripStartDate,
  tripEndDate,
  dayNotes,
  onUpdateDayNotes,
  onHealthCheck,
  healthCheckLoading,
  healthCheckDone,
  healthIssuesByItem,
  travelSegments,
  focusedItemId,
  onFocusIssue,
  onSuggestGap,
  activeGapKey,
  onRainPlan,
  rainPlanLoading,
  onDayRoute,
  dayRouteLoading
}) => {
  // Form states for editing existing transportation items
  const [showFlightForm, setShowFlightForm] = useState(false);
  const [editingFlight, setEditingFlight] = useState<ItineraryItem | null>(null);
  const [showBusForm, setShowBusForm] = useState(false);
  const [editingBus, setEditingBus] = useState<ItineraryItem | null>(null);
  const [showTrainForm, setShowTrainForm] = useState(false);
  const [editingTrain, setEditingTrain] = useState<ItineraryItem | null>(null);

  // Day notes editing state
  const [editingDayNotes, setEditingDayNotes] = useState(false);
  const [dayNotesValue, setDayNotesValue] = useState(dayNotes || '');

  // Update local state when dayNotes prop changes
  useEffect(() => {
    setDayNotesValue(dayNotes || '');
  }, [dayNotes]);

  const [{ isOver }, drop] = useDrop(() => ({
    accept: ['place', 'itinerary-item'],
    drop: (item: Place | ItineraryItem) => {
      if ('place_id' in item) {
        // It's a place from wishlist
        onDrop(item);
      } else if ('id' in item && onMoveItem) {
        // It's an itinerary item being moved between days
        onMoveItem(item.id, day.dayNumber);
      }
    },
    collect: (monitor) => ({
      isOver: monitor.isOver(),
    }),
  }));

  const getSortTime = (item: ItineraryItem): string => {
    // For flights, use arrival time for sorting (when traveler reaches destination)
    if (item.type === 'flight' && item.flightInfo?.arrival?.time) {
      return item.flightInfo.arrival.time;
    }
    // For other activities, use the regular time
    return item.time;
  };

  const sortedItems = items.sort((a, b) => {
    const timeA = getSortTime(a);
    const timeB = getSortTime(b);
    return timeA.localeCompare(timeB);
  });

  const gapsByNextItem: Record<string, ItineraryGap> = {};
  let endOfDayGap: ItineraryGap | null = null;
  if (onSuggestGap) {
    findGaps(items, day.dayNumber).forEach((gap) => {
      if (gap.endOfDay) endOfDayGap = gap;
      else if (gap.beforeItemId) gapsByNextItem[gap.beforeItemId] = gap;
    });
  }

  const renderGapPrompt = (gap: ItineraryGap) => (
    <button
      onClick={() => onSuggestGap?.(gap)}
      className={`w-full mb-2 flex items-center justify-between gap-2 rounded-lg border-2 border-dashed px-3 py-2 text-left text-sm ${
        activeGapKey === gap.key
          ? 'border-blue-400 bg-blue-50 text-blue-800'
          : 'border-blue-200 text-blue-700 hover:bg-blue-50 hover:border-blue-300'
      }`}
    >
      <span className="flex items-center font-medium">
        <SparklesIcon className="h-4 w-4 mr-1.5 flex-shrink-0" />
        {gap.endOfDay ? '晚上還可以去哪？' : '這段可以做什麼？'}
      </span>
      <span className="text-xs text-blue-600 whitespace-nowrap">
        {gap.start}–{gap.end} · {formatGapLength(gap.minutes)}
      </span>
    </button>
  );

  // Flight handling functions removed - using top-level Add Flight button instead
  // const handleAddFlight = (flightInfo: FlightInfo) => { ... }

  // Flight editing functions (for existing flights only)
  const handleEditFlight = (item: ItineraryItem) => {
    setEditingFlight(item);
    setShowFlightForm(true);
  };

  const handleUpdateFlight = (flightInfo: FlightInfo, notes?: string, cost?: number) => {
    if (editingFlight && onUpdateItem) {
      onUpdateItem(editingFlight.id, {
        flightInfo,
        time: flightInfo.arrival.time,
        title: `${flightInfo.airline} ${flightInfo.flightNumber}`,
        description: `${flightInfo.departure.airportCode} → ${flightInfo.arrival.airportCode}`,
        notes: notes || editingFlight.notes || '',
        cost: cost,
      } as any);
    }
    setEditingFlight(null);
    setShowFlightForm(false);
  };

  const handleCancelFlightForm = () => {
    setShowFlightForm(false);
    setEditingFlight(null);
  };
  
  // Bus editing functions
  const handleEditBus = (item: ItineraryItem) => {
    console.log('🚌 handleEditBus called with item:', item);
    console.log('🚌 item.busInfo:', item.busInfo);
    console.log('🚌 item type:', item.type);
    
    if (!item.busInfo) {
      console.error('🚌 No busInfo found in item:', item);
      toast.error('Bus information not found. Cannot edit.');
      return;
    }
    
    setEditingBus(item);
    setShowBusForm(true);
    console.log('🚌 Bus edit form opened');
  };

  const handleEditTrain = (item: ItineraryItem) => {
    console.log('🚄 handleEditTrain called with item:', item);
    console.log('🚄 item.trainInfo:', item.trainInfo);
    
    if (!item.trainInfo) {
      console.error('🚄 No trainInfo found in item:', item);
      toast.error('Train information not found. Cannot edit.');
      return;
    }
    setEditingTrain(item);
    setShowTrainForm(true);
    console.log('🚄 Train edit form opened');
  };

  const handleUpdateBus = (busInfo: BusInfo, notes?: string, cost?: number) => {
    console.log('🚌 handleUpdateBus called with:', busInfo);
    console.log('🚌 editingBus:', editingBus);
    console.log('🚌 onUpdateItem available:', !!onUpdateItem);
    
    if (!editingBus) {
      console.error('🚌 No editingBus found');
      return;
    }
    
    if (!onUpdateItem) {
      console.error('🚌 No onUpdateItem function provided');
      return;
    }

    // Calculate the new day based on arrival date
    let newDay = editingBus.day; // Default to current day
    
    if (tripStartDate && busInfo.arrival.date) {
      try {
        const tripStart = new Date(tripStartDate);
        const arrivalDate = new Date(busInfo.arrival.date);
        
        // Calculate day difference (same logic as in TripPlanningPage)
        const timeDiff = arrivalDate.getTime() - tripStart.getTime();
        const dayDiff = Math.floor(timeDiff / (1000 * 3600 * 24));
        newDay = Math.max(1, dayDiff + 1);
        
        console.log('🚌 Day recalculation:', {
          tripStartDate,
          arrivalDate: busInfo.arrival.date,
          dayDiff,
          newDay,
          originalDay: editingBus.day
        });
      } catch (error) {
        console.error('🚌 Error calculating day:', error);
        // Keep original day if calculation fails
      }
    }

    // Create the update object with all necessary fields
    const updateData = {
      type: 'bus' as const,
      day: newDay,
      busInfo: busInfo,
      time: busInfo.arrival.time,
      title: `${busInfo.company} ${busInfo.busNumber}`,
      description: `${busInfo.departure.city} → ${busInfo.arrival.city}`,
      notes: notes || editingBus.notes || '',
      cost: cost,
      place: {
        name: `${busInfo.company} ${busInfo.busNumber}`,
        address: `${busInfo.departure.city} → ${busInfo.arrival.city}`,
        coordinates: undefined,
        place_id: editingBus.place?.place_id || `bus_${editingBus.id}`,
        types: ['bus'],
        rating: 0,
        photos: []
      }
    };
    
    console.log('🚌 Calling onUpdateItem with:', {
      itemId: editingBus.id,
      updateData,
      dayChanged: newDay !== editingBus.day
    });
    
    try {
      onUpdateItem(editingBus.id, updateData);
      console.log('🚌 onUpdateItem called successfully');
      
      if (newDay !== editingBus.day) {
        toast.success(`Bus ${busInfo.company} ${busInfo.busNumber} updated and moved to Day ${newDay}`);
      } else {
        toast.success(`Bus ${busInfo.company} ${busInfo.busNumber} updated successfully`);
      }
    } catch (error) {
      console.error('🚌 Error calling onUpdateItem:', error);
      toast.error('Failed to update bus information');
    }
    
    // Close the form
    setEditingBus(null);
    setShowBusForm(false);
  };

  const handleCancelBusForm = () => {
    setShowBusForm(false);
    setEditingBus(null);
  };

  const handleUpdateTrain = (trainInfo: TrainInfo, notes?: string, cost?: number) => {
    console.log('🚄 handleUpdateTrain called with:', trainInfo);
    console.log('🚄 editingTrain:', editingTrain);
    console.log('🚄 onUpdateItem available:', !!onUpdateItem);
    
    if (!editingTrain) {
      console.error('🚄 No editingTrain found');
      return;
    }
    
    if (!onUpdateItem) {
      console.error('🚄 No onUpdateItem function provided');
      return;
    }

    let newDay = editingTrain.day;
    if (tripStartDate && trainInfo.arrival.date) {
      try {
        const tripStart = new Date(tripStartDate);
        const arrivalDate = new Date(trainInfo.arrival.date);
        newDay = Math.floor((arrivalDate.getTime() - tripStart.getTime()) / (1000 * 60 * 60 * 24)) + 1;
      } catch (error) {
        console.error('Error calculating day:', error);
      }
    }

    const updateData = {
      type: 'train' as const,
      day: newDay,
      trainInfo: trainInfo,
      time: trainInfo.arrival.time,
      title: `${trainInfo.company} ${trainInfo.trainNumber}`,
      description: `${trainInfo.departure.city} → ${trainInfo.arrival.city}`,
      notes: notes || editingTrain.notes || '',
      cost: cost,
      place: {
        name: `${trainInfo.company} ${trainInfo.trainNumber}`,
        address: `${trainInfo.departure.city} → ${trainInfo.arrival.city}`,
        coordinates: undefined,
        place_id: editingTrain.place?.place_id || `train_${editingTrain.id}`,
        types: ['train'],
        rating: 0,
        photos: []
      }
    };

    console.log('🚄 Calling onUpdateItem with:', {
      itemId: editingTrain.id,
      updateData,
      dayChanged: newDay !== editingTrain.day
    });

    try {
      onUpdateItem(editingTrain.id, updateData);
      console.log('🚄 onUpdateItem called successfully');
      
      if (newDay !== editingTrain.day) {
        toast.success(`Train ${trainInfo.company} ${trainInfo.trainNumber} updated and moved to Day ${newDay}`);
      } else {
        toast.success(`Train ${trainInfo.company} ${trainInfo.trainNumber} updated successfully`);
      }
    } catch (error) {
      console.error('🚄 Error calling onUpdateItem:', error);
      toast.error('Failed to update train information');
    }
    
    setEditingTrain(null);
    setShowTrainForm(false);
  };

  const handleCancelTrainForm = () => {
    setShowTrainForm(false);
    setEditingTrain(null);
  };

  // Day notes save handler
  const handleSaveDayNotes = async () => {
    if (onUpdateDayNotes && dayNotesValue !== (dayNotes || '')) {
      await onUpdateDayNotes(day.dayNumber, dayNotesValue);
    }
    setEditingDayNotes(false);
  };

  return (
    <div
      ref={drop}
      className={`border-2 border-dashed rounded-lg p-4 transition-colors ${
        isOver 
          ? 'border-blue-400 bg-blue-50' 
          : 'border-gray-200 hover:border-gray-300'
      }`}
    >
      <div className="flex items-center justify-between mb-3">
        <div className="text-left">
          <h3 className="font-medium text-gray-900 text-left">
            Day {day.dayNumber}
          </h3>
          <p className="text-sm text-gray-500 text-left">
            {format(day.date, 'EEEE, MMM d')}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-3">
          <div className="text-xs text-gray-400">
            {items.length} {items.length === 1 ? 'activity' : 'activities'}
          </div>
          {(() => {
            const dayCost = items.reduce((sum, item) => {
              // Use item.cost for activities/transport, or hotelInfo.totalPrice for hotels
              const itemCost = (item as any).cost || 0;
              const hotelCost = (item.type === 'accommodation' && item.hotelInfo?.totalPrice) ? item.hotelInfo.totalPrice : 0;
              return sum + itemCost + hotelCost;
            }, 0);
            return dayCost > 0 ? (
              <div className="text-xs font-medium text-green-700 bg-green-50 px-2 py-0.5 rounded">
                ${dayCost.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
              </div>
            ) : null;
          })()}
          {onHealthCheck && items.length > 0 && (
            <button
              onClick={onHealthCheck}
              disabled={healthCheckLoading}
              className="inline-flex items-center px-2.5 py-1 border border-blue-600 text-blue-700 bg-white text-xs font-medium rounded hover:bg-blue-50 disabled:opacity-50"
            >
              <ShieldCheckIcon className="h-4 w-4 mr-1" />
              {healthCheckLoading ? '檢查中…' : healthCheckDone ? '重新健檢' : '行程健檢'}
            </button>
          )}
          {onRainPlan && items.length > 0 && (
            <button
              onClick={onRainPlan}
              disabled={rainPlanLoading}
              className="inline-flex items-center px-2.5 py-1 border border-blue-600 text-blue-700 bg-white text-xs font-medium rounded hover:bg-blue-50 disabled:opacity-50"
            >
              <CloudIcon className="h-4 w-4 mr-1" />
              {rainPlanLoading ? '準備中…' : '雨天備案'}
            </button>
          )}
          {onDayRoute && items.length > 1 && (
            <button
              onClick={onDayRoute}
              disabled={dayRouteLoading}
              className="inline-flex items-center px-2.5 py-1 border border-blue-600 text-blue-700 bg-white text-xs font-medium rounded hover:bg-blue-50 disabled:opacity-50"
            >
              <MapIcon className="h-4 w-4 mr-1" />
              {dayRouteLoading ? '排列中…' : '建議路徑'}
            </button>
          )}
        </div>
      </div>

      {/* Day Notes - Editable */}
      <div className="mb-4 p-3 bg-gray-50 rounded-lg">
        <label className="block text-sm font-medium text-gray-700 mb-2">
          Day Notes
        </label>
        {editingDayNotes ? (
          <div className="space-y-2">
            <textarea
              className="w-full p-2 border border-gray-300 rounded-md text-sm text-left"
              rows={2}
              placeholder="Add notes for this day..."
              value={dayNotesValue}
              onChange={(e) => setDayNotesValue(e.target.value)}
            />
            <div className="flex space-x-2">
              <button
                onClick={handleSaveDayNotes}
                className="px-3 py-1 bg-blue-600 text-white text-xs rounded hover:bg-blue-700"
              >
                Save
              </button>
              <button
                onClick={() => {
                  setEditingDayNotes(false);
                  setDayNotesValue(dayNotes || '');
                }}
                className="px-3 py-1 bg-gray-300 text-gray-700 text-xs rounded hover:bg-gray-400"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div 
            className="text-sm text-gray-600 text-left whitespace-pre-wrap cursor-pointer hover:bg-gray-100 p-2 rounded min-h-[2rem]"
            onClick={() => {
              setEditingDayNotes(true);
              setDayNotesValue(dayNotes || '');
            }}
          >
            {dayNotesValue || 'Click to add notes for this day...'}
          </div>
        )}
      </div>

      <div className="space-y-3">
        {sortedItems.length === 0 ? (
          <div className="text-center py-6">
            <p className="text-sm text-gray-500 mb-2">
              {isOver ? 'Drop here to add to this day' : 'Drag places here to plan your day'}
            </p>
            {/* Flight button removed - using top-level Add Flight button instead */}
          </div>
        ) : (
          sortedItems.map((item, index) => {
            // Check if this is a hotel/accommodation item
            // Only treat as hotel if explicitly typed as accommodation OR has hotelInfo
            // Don't rely solely on place.types since Google Maps may tag non-hotel places with 'lodging'
            const isHotelItem = item.type === 'accommodation' || !!item.hotelInfo;
            const prevItem = index > 0 ? sortedItems[index - 1] : null;
            const travel = prevItem
              ? travelSegments?.find((t) => t.from_item_id === prevItem.id && t.to_item_id === item.id)
              : undefined;
            // Gap is computed from the current times so the connector stays correct after edits/applied fixes
            const toMinutes = (t?: string) => {
              const m = /^(\d{1,2}):(\d{2})/.exec(t || '');
              return m ? Number(m[1]) * 60 + Number(m[2]) : null;
            };
            const prevStart = prevItem ? toMinutes(prevItem.time) : null;
            const itemStart = toMinutes(item.time);
            const liveGap = travel && prevItem && prevStart !== null && itemStart !== null
              ? itemStart - (prevStart + (prevItem.duration || 0))
              : null;
            const travelTooTight = !!travel && liveGap !== null && travel.minutes > liveGap;
            const itemIssues = healthIssuesByItem?.[item.id] || [];
            const gapBefore = gapsByNextItem[item.id];

            return (
              <div key={item.id}>
                {gapBefore && renderGapPrompt(gapBefore)}
                {travel && (
                  <div className="flex items-center pl-6 -mt-1 mb-2 text-xs">
                    <span className={`w-0.5 h-5 mr-2 ${travelTooTight ? 'bg-red-300' : 'bg-gray-200'}`}></span>
                    <span className={travelTooTight ? 'text-red-700' : 'text-gray-500'}>
                      {TRAVEL_MODE_LABELS[travel.mode] || travel.mode}約 {travel.minutes} 分{travel.estimated ? '（估計）' : ''}
                    </span>
                    {travelTooTight && (
                      <span className="ml-1 font-semibold text-red-700">
                        · {liveGap !== null && liveGap <= 0 ? '沒有預留移動時間' : `只預留 ${liveGap} 分`}
                      </span>
                    )}
                  </div>
                )}
                <div className={focusedItemId === item.id ? 'rounded-lg ring-2 ring-blue-300' : ''}>
                {item.flightInfo ? (
                  <FlightCard
                    flightInfo={item.flightInfo}
                    time={formatTime ? formatTime(item.time || '') : (item.time || '')}
                    onEdit={() => handleEditFlight(item)}
                    onDelete={() => onRemoveItem(item.id)}
                    tripEndDate={tripEndDate}
                    notes={item.notes}
                  />
                ) : item.busInfo ? (
                  <BusCard
                    busInfo={item.busInfo}
                    time={formatTime ? formatTime(item.time || '') : (item.time || '')}
                    onEdit={() => handleEditBus(item)}
                    onDelete={() => onRemoveItem(item.id)}
                    tripEndDate={tripEndDate}
                    notes={item.notes}
                  />
                ) : item.trainInfo ? (
                  <TrainCard
                    trainInfo={item.trainInfo}
                    time={formatTime ? formatTime(item.time || '') : (item.time || '')}
                    onEdit={() => handleEditTrain(item)}
                    onDelete={() => onRemoveItem(item.id)}
                    notes={item.notes}
                  />
                ) : isHotelItem ? (
                  <HotelCard
                    hotelInfo={{
                      name: item.hotelInfo?.name || item.title || item.place?.name || 'Hotel',
                      address: item.hotelInfo?.address || item.description || item.place?.formatted_address || item.place?.address || '',
                      checkInDate: item.hotelInfo?.checkInDate || '',
                      checkOutDate: item.hotelInfo?.checkOutDate || '',
                      rating: item.hotelInfo?.rating || item.place?.rating,
                      user_ratings_total: item.place?.user_ratings_total,
                      notes: item.hotelInfo?.notes || item.notes || '',
                      roomType: item.hotelInfo?.roomType,
                      confirmationNumber: item.hotelInfo?.confirmationNumber,
                      coordinates: item.hotelInfo?.coordinates,
                      types: item.place?.types || ['lodging']
                    }}
                    time={formatTime ? formatTime(item.time || '') : (item.time || '')}
                    isCheckIn={(item as any).calculatedHotelStatus?.isCheckIn || false}
                    isCheckOut={(item as any).calculatedHotelStatus?.isCheckOut || false}
                    onEdit={() => {
                      const hotelStayId = item.id.split('_day_')[0];
                      if (onEditHotel) {
                        onEditHotel(hotelStayId);
                      }
                    }}
                    onDelete={() => onRemoveItem(item.id)}
                  />
                ) : (
                  <DraggableItineraryItem
                    item={item}
                    onRemove={onRemoveItem}
                    onUpdate={onUpdateItem}
                    onEditHotel={onEditHotel}
                    formatTime={formatTime}
                  />
                )}
                </div>
                {itemIssues.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-1.5">
                    {itemIssues.map((issue) => (
                      <button
                        key={issue.id}
                        onClick={() => onFocusIssue?.(issue)}
                        className={`px-2 py-0.5 rounded-full border text-xs font-medium ${SEVERITY_STYLES[issue.severity].badge}`}
                      >
                        {issue.badge}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
        {sortedItems.length > 0 && endOfDayGap && <div className="mt-2">{renderGapPrompt(endOfDayGap)}</div>}
      </div>

      {isOver && (
        <div className="mt-2 text-center">
          <div className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-blue-100 text-blue-800">
            Drop to add to Day {day.dayNumber}
          </div>
        </div>
      )}

      {/* Flight Form Modal - for editing existing flights only */}
      {showFlightForm && editingFlight && (
        <FlightForm
          initialData={editingFlight.flightInfo}
          onSave={handleUpdateFlight}
          onCancel={handleCancelFlightForm}
          initialNotes={editingFlight.notes}
          initialCost={(editingFlight as any).cost}
        />
      )}

      {/* Bus Form Modal - for editing existing bus items */}
      {showBusForm && editingBus && (
        <BusForm
          initialData={editingBus.busInfo}
          onSave={handleUpdateBus}
          onCancel={handleCancelBusForm}
          tripStartDate={editingBus.busInfo?.departure.date}
          tripEndDate={tripEndDate}
          initialNotes={editingBus.notes}
          initialCost={(editingBus as any).cost}
        />
      )}

      {showTrainForm && editingTrain && (
        <TrainForm
          initialData={editingTrain.trainInfo}
          onSubmit={handleUpdateTrain}
          onCancel={handleCancelTrainForm}
          tripStartDate={editingTrain.trainInfo?.departure.date}
          tripEndDate={tripEndDate}
          initialNotes={editingTrain.notes}
          initialCost={(editingTrain as any).cost}
        />
      )}
    </div>
  );
};

export default ItineraryDay;
