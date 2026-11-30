import React from 'react';
import {
  ArrowPathIcon,
  CheckIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  HeartIcon,
  PlusIcon,
  SparklesIcon,
  StarIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { TRAVEL_MODE_LABELS } from '../services/healthCheck';
import {
  GAP_CATEGORIES,
  GapCategory,
  GapSuggestion,
  GapSuggestionResult,
  GapTravel,
  ItineraryGap,
  formatGapLength,
} from '../services/gapSuggestions';

interface GapSuggestionPanelProps {
  gap: ItineraryGap;
  afterTitle?: string;
  beforeTitle?: string;
  category: GapCategory;
  hasWishlist: boolean;
  status: 'loading' | 'done' | 'error';
  result?: GapSuggestionResult;
  error?: string;
  isStale: boolean;
  addedPlaceIds: string[];
  focusedPlaceId?: string | null;
  onCategoryChange: (category: GapCategory) => void;
  onAdd: (suggestion: GapSuggestion) => void;
  onFocus: (suggestion: GapSuggestion) => void;
  onRerun: () => void;
  onClose: () => void;
}

const LOADING_STEPS = ['在前後兩站附近找評價高的地點', '確認這天的營業時間', '計算過去和離開的交通時間', '挑出最適合這趟行程的選項'];

const addMinutes = (time: string, minutes: number): string => {
  const m = /^(\d{1,2}):(\d{2})/.exec(time);
  if (!m) return time;
  const total = Math.min(Number(m[1]) * 60 + Number(m[2]) + minutes, 23 * 60 + 59);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

const travelText = (travel?: GapTravel | null): string | null =>
  travel
    ? `${TRAVEL_MODE_LABELS[travel.mode] || travel.mode}約 ${travel.minutes} 分${travel.estimated ? '（估計）' : ''}`
    : null;

const GapSuggestionPanel: React.FC<GapSuggestionPanelProps> = ({
  gap,
  afterTitle,
  beforeTitle,
  category,
  hasWishlist,
  status,
  result,
  error,
  isStale,
  addedPlaceIds,
  focusedPlaceId,
  onCategoryChange,
  onAdd,
  onFocus,
  onRerun,
  onClose,
}) => {
  const suggestions = result?.suggestions || [];
  const categories = GAP_CATEGORIES.filter((c) => c.key !== 'wishlist' || hasWishlist);

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="text-left">
          <h3 className="text-md font-medium text-gray-900 flex items-center">
            <SparklesIcon className="h-5 w-5 mr-2 text-blue-600 flex-shrink-0" />
            {gap.endOfDay ? '晚上還可以去哪？' : '這段可以做什麼？'} · Day {gap.day}
          </h3>
          <p className="text-xs text-gray-500 mt-1">
            {gap.start}–{gap.end}（{formatGapLength(gap.minutes)}）
            {result?.weekday ? ` · ${result.date}（${result.weekday}）` : ''}
          </p>
          {(afterTitle || beforeTitle) && (
            <p className="text-xs text-gray-500 mt-0.5">
              {afterTitle || '…'} → {beforeTitle ? `${beforeTitle}${gap.endOfDay ? '（回飯店）' : ''}` : gap.endOfDay ? '今天結束' : '…'}
            </p>
          )}
        </div>
        <div className="flex items-center space-x-1">
          {status !== 'loading' && (
            <button
              onClick={onRerun}
              className="p-2 text-gray-500 hover:text-blue-600 border border-gray-200 rounded-md"
              aria-label="重新推薦"
              title="重新推薦"
            >
              <ArrowPathIcon className="h-4 w-4" />
            </button>
          )}
          <button
            onClick={onClose}
            className="p-2 text-gray-500 hover:text-gray-700 border border-gray-200 rounded-md"
            aria-label="關閉推薦，回到地點搜尋"
            title="關閉"
          >
            <XMarkIcon className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {categories.map((c) => (
          <button
            key={c.key}
            onClick={() => onCategoryChange(c.key)}
            disabled={status === 'loading' && c.key === category}
            className={`px-3 py-1 rounded-full border text-xs font-medium ${
              c.key === category
                ? 'bg-blue-600 border-blue-600 text-white'
                : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>

      {status === 'loading' && (
        <div className="space-y-3">
          <div className="flex items-center text-sm text-gray-700">
            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-500 mr-2"></div>
            正在找 {gap.start}–{gap.end} 可以去的地方…
          </div>
          <ul className="space-y-2 text-sm text-gray-600 text-left">
            {LOADING_STEPS.map((step) => (
              <li key={step} className="flex items-center">
                <span className="w-1.5 h-1.5 rounded-full bg-blue-400 mr-2 animate-pulse"></span>
                {step}
              </li>
            ))}
          </ul>
        </div>
      )}

      {status === 'error' && (
        <div className="p-3 rounded-lg border border-red-200 bg-red-50 text-left">
          <p className="text-sm text-red-700">{error || '推薦失敗，請稍後再試。'}</p>
          <button onClick={onRerun} className="mt-2 px-3 py-1 bg-blue-600 text-white text-xs rounded hover:bg-blue-700">
            重試
          </button>
        </div>
      )}

      {status === 'done' && result && (
        <>
          {isStale && (
            <div className="p-2 rounded-md bg-gray-50 border border-gray-200 text-xs text-gray-600 text-left flex items-center justify-between gap-2">
              <span>行程已經變更，推薦的時段可能不是最新的。</span>
              <button onClick={onRerun} className="text-blue-600 hover:text-blue-800 font-medium whitespace-nowrap">
                重新推薦
              </button>
            </div>
          )}

          {suggestions.length === 0 && (
            <div className="p-4 rounded-lg border border-gray-200 bg-gray-50 text-left">
              <p className="text-sm text-gray-700">{result.message || '這個空檔沒有找到合適的地點。'}</p>
            </div>
          )}

          <div className="space-y-3">
            {suggestions.map((s, index) => {
              const added = addedPlaceIds.includes(s.place_id);
              const travelIn = travelText(s.travel_in);
              const travelOut = travelText(s.travel_out);
              return (
                <div
                  key={s.place_id}
                  className={`p-3 rounded-lg border border-gray-200 bg-white text-left ${
                    focusedPlaceId === s.place_id ? 'ring-2 ring-blue-300' : ''
                  }`}
                >
                  <div className="flex items-start">
                    <span className="flex-shrink-0 w-6 h-6 mr-2 rounded-full bg-blue-600 text-white text-xs font-semibold flex items-center justify-center">
                      {String.fromCharCode(65 + index)}
                    </span>
                    <div className="flex-1 min-w-0 space-y-1">
                      <button
                        onClick={() => onFocus(s)}
                        className="block text-sm font-semibold text-gray-900 text-left hover:underline"
                      >
                        {s.name}
                      </button>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-600">
                        {s.from_wishlist && (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-pink-50 border border-pink-200 text-pink-700">
                            <HeartIcon className="h-3 w-3 mr-0.5" />
                            願望清單{s.interest ? ` ${s.interest}` : ''}
                          </span>
                        )}
                        {s.type_label && !s.from_wishlist && <span>{s.type_label}</span>}
                        {s.rating ? (
                          <span className="inline-flex items-center">
                            <StarIcon className="h-3 w-3 mr-0.5 text-yellow-500" />
                            {s.rating}
                            {s.rating_count ? `（${s.rating_count.toLocaleString()}）` : ''}
                          </span>
                        ) : null}
                      </div>
                      <p className="text-xs text-gray-700 flex items-center">
                        <ClockIcon className="h-3.5 w-3.5 mr-1 text-gray-500 flex-shrink-0" />
                        {s.start}–{addMinutes(s.start, s.duration)}（停留 {s.duration} 分）
                        {s.hours_today ? <span className="ml-2 text-gray-500">營業 {s.hours_today}</span> : null}
                      </p>
                      {(travelIn || travelOut) && (
                        <p className="text-xs text-gray-500">
                          {travelIn ? `前一站過去 ${travelIn}` : ''}
                          {travelIn && travelOut ? ' · ' : ''}
                          {travelOut ? `再到下一站 ${travelOut}` : ''}
                        </p>
                      )}
                      {s.reason && (
                        <p className="text-sm text-gray-800 bg-blue-50 border border-blue-100 rounded px-2 py-1">
                          <span className="text-xs font-semibold text-blue-700 mr-1">為什麼推薦</span>
                          {s.reason}
                        </p>
                      )}
                      {s.warnings.map((warning) => (
                        <p key={warning} className="text-xs text-amber-800 flex items-start">
                          <ExclamationTriangleIcon className="h-3.5 w-3.5 mr-1 mt-0.5 text-amber-600 flex-shrink-0" />
                          {warning}
                        </p>
                      ))}
                      <div className="pt-1">
                        {added ? (
                          <span className="inline-flex items-center text-xs text-green-700 font-medium">
                            <CheckIcon className="h-4 w-4 mr-1" />
                            已加入行程
                          </span>
                        ) : (
                          <button
                            onClick={() => onAdd(s)}
                            className="inline-flex items-center px-3 py-1.5 bg-blue-600 text-white text-xs rounded hover:bg-blue-700"
                          >
                            <PlusIcon className="h-3.5 w-3.5 mr-1" />
                            加入行程（{s.start}）
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {suggestions.length > 0 && (
            <p className="text-xs text-gray-500 text-left">
              資料來源：Google 地點、營業時間與路線
              {result.ai_used ? '；由 Gemini 依你的行程挑選並說明' : '；AI 說明暫時無法使用，以評分和距離排序'}。
            </p>
          )}
          <p className="text-xs text-gray-500 text-left">
            加入只會修改畫面上的行程，按「Save Itinerary」後才會儲存；加入後可以復原。
          </p>
        </>
      )}
    </div>
  );
};

export default GapSuggestionPanel;
