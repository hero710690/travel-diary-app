import React from 'react';
import {
  ArrowPathIcon,
  ArrowsRightLeftIcon,
  CheckIcon,
  CloudIcon,
  ExclamationTriangleIcon,
  StarIcon,
  SunIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { TRAVEL_MODE_LABELS } from '../services/healthCheck';
import { EXPOSURE_STYLES, RainAlternative, RainItemPlan, RainPlanResult } from '../services/rainPlan';

interface RainPlanPanelProps {
  day: number;
  status: 'loading' | 'done' | 'error';
  result?: RainPlanResult;
  error?: string;
  isStale: boolean;
  swapped: Record<string, string>;   // item id -> name of the alternative it was swapped for
  focusedItemId?: string | null;
  onSwap: (plan: RainItemPlan, alt: RainAlternative) => void;
  onFocus: (plan: RainItemPlan) => void;
  onRerun: () => void;
  onClose: () => void;
}

const LOADING_STEPS = ['判斷每個行程是室內還是戶外', '查這天的天氣預報', '在戶外行程附近找同時段有開的室內地點', '挑出最適合的備案'];

const RainPlanPanel: React.FC<RainPlanPanelProps> = ({
  day,
  status,
  result,
  error,
  isStale,
  swapped,
  focusedItemId,
  onSwap,
  onFocus,
  onRerun,
  onClose,
}) => {
  const affected = (result?.items || []).filter((i) => i.exposure === 'outdoor' || i.exposure === 'partly');
  const indoor = (result?.items || []).filter((i) => i.exposure === 'indoor');
  const unknown = (result?.items || []).filter((i) => i.exposure === 'unknown');
  const forecast = result?.forecast;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="text-left">
          <h3 className="text-md font-medium text-gray-900 flex items-center">
            <CloudIcon className="h-5 w-5 mr-2 text-blue-600 flex-shrink-0" />
            雨天備案 · Day {day}
          </h3>
          {result?.date && (
            <p className="text-xs text-gray-500 mt-1">
              {result.date}（{result.weekday}）
            </p>
          )}
        </div>
        <div className="flex items-center space-x-1">
          {status !== 'loading' && (
            <button
              onClick={onRerun}
              className="p-2 text-gray-500 hover:text-blue-600 border border-gray-200 rounded-md"
              aria-label="重新產生"
              title="重新產生"
            >
              <ArrowPathIcon className="h-4 w-4" />
            </button>
          )}
          <button
            onClick={onClose}
            className="p-2 text-gray-500 hover:text-gray-700 border border-gray-200 rounded-md"
            aria-label="關閉雨天備案，回到地點搜尋"
            title="關閉"
          >
            <XMarkIcon className="h-4 w-4" />
          </button>
        </div>
      </div>

      {status === 'loading' && (
        <div className="space-y-3">
          <div className="flex items-center text-sm text-gray-700">
            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-500 mr-2"></div>
            正在準備 Day {day} 的雨天備案…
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
          <p className="text-sm text-red-700">{error || '雨天備案產生失敗，請稍後再試。'}</p>
          <button onClick={onRerun} className="mt-2 px-3 py-1 bg-blue-600 text-white text-xs rounded hover:bg-blue-700">
            重試
          </button>
        </div>
      )}

      {status === 'done' && result && (
        <>
          {isStale && (
            <div className="p-2 rounded-md bg-gray-50 border border-gray-200 text-xs text-gray-600 text-left flex items-center justify-between gap-2">
              <span>行程已經變更，備案可能不是最新的。</span>
              <button onClick={onRerun} className="text-blue-600 hover:text-blue-800 font-medium whitespace-nowrap">
                重新產生
              </button>
            </div>
          )}

          {forecast ? (
            <div
              className={`p-3 rounded-lg border text-left flex items-start ${
                forecast.rainy ? 'border-blue-200 bg-blue-50' : 'border-gray-200 bg-gray-50'
              }`}
            >
              {forecast.rainy ? (
                <CloudIcon className="h-6 w-6 mr-2 text-blue-600 flex-shrink-0" />
              ) : (
                <SunIcon className="h-6 w-6 mr-2 text-amber-500 flex-shrink-0" />
              )}
              <div>
                <p className="text-sm font-semibold text-gray-900">
                  {forecast.description || '天氣預報'}
                  {forecast.rain_probability != null && ` · 降雨機率 ${forecast.rain_probability}%`}
                  {forecast.min_temp != null && forecast.max_temp != null && ` · ${forecast.min_temp}–${forecast.max_temp}°C`}
                </p>
                <p className="text-xs text-gray-600 mt-0.5">
                  {forecast.rainy ? '這天很可能會下雨，建議先看好下面的備案。' : '目前預報下雨機會不高，備案先放著參考。'}
                  （Google 天氣預報）
                </p>
              </div>
            </div>
          ) : result.forecast_message ? (
            <p className="text-xs text-gray-600 text-left p-2 rounded-md bg-gray-50 border border-gray-200">
              {result.forecast_message}
            </p>
          ) : null}

          {affected.length === 0 && (
            <div className="p-4 rounded-lg border border-green-200 bg-green-50 text-left">
              <p className="text-sm font-medium text-green-800">Day {day} 沒有受下雨影響的戶外行程。</p>
            </div>
          )}

          <div className="space-y-3">
            {affected.map((plan) => {
              const style = EXPOSURE_STYLES[plan.exposure];
              const swappedTo = swapped[plan.item_id];
              return (
                <div
                  key={plan.item_id}
                  className={`p-3 rounded-lg border border-gray-200 bg-white text-left ${
                    focusedItemId === plan.item_id ? 'ring-2 ring-blue-300' : ''
                  }`}
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`px-2 py-0.5 rounded-full border text-xs font-medium ${style.badge}`}>{style.label}</span>
                    <button
                      onClick={() => onFocus(plan)}
                      className="text-sm font-semibold text-gray-900 text-left hover:underline"
                    >
                      {plan.time} {plan.title}
                    </button>
                  </div>
                  {plan.note && <p className="text-xs text-gray-600 mt-1">{plan.note}</p>}

                  {swappedTo ? (
                    <p className="mt-2 text-xs text-green-700 font-medium flex items-center">
                      <CheckIcon className="h-4 w-4 mr-1" />
                      已換成 {swappedTo}
                    </p>
                  ) : plan.alternatives.length === 0 ? (
                    <p className="mt-2 text-xs text-gray-500">附近沒有找到同時段有開的室內地點。</p>
                  ) : (
                    <div className="mt-2 space-y-2">
                      <p className="text-xs font-semibold text-gray-700">下雨的話可以改去：</p>
                      {plan.alternatives.map((alt) => (
                        <div key={alt.place_id} className="p-2 rounded-md border border-blue-100 bg-blue-50">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 space-y-0.5">
                              <p className="text-sm font-semibold text-gray-900">{alt.name}</p>
                              <p className="text-xs text-gray-600 flex flex-wrap items-center gap-x-2">
                                {alt.type_label && <span>{alt.type_label}</span>}
                                {alt.rating ? (
                                  <span className="inline-flex items-center">
                                    <StarIcon className="h-3 w-3 mr-0.5 text-yellow-500" />
                                    {alt.rating}
                                    {alt.rating_count ? `（${alt.rating_count.toLocaleString()}）` : ''}
                                  </span>
                                ) : null}
                                {alt.travel_from_original && (
                                  <span>
                                    從原地點{TRAVEL_MODE_LABELS[alt.travel_from_original.mode] || alt.travel_from_original.mode}
                                    約 {alt.travel_from_original.minutes} 分
                                    {alt.travel_from_original.estimated ? '（估計）' : ''}
                                  </span>
                                )}
                                {alt.hours_today && <span>營業 {alt.hours_today}</span>}
                              </p>
                              {alt.reason && <p className="text-sm text-gray-800">{alt.reason}</p>}
                              {alt.warnings.map((w) => (
                                <p key={w} className="text-xs text-amber-800 flex items-start">
                                  <ExclamationTriangleIcon className="h-3.5 w-3.5 mr-1 mt-0.5 text-amber-600 flex-shrink-0" />
                                  {w}
                                </p>
                              ))}
                            </div>
                            <button
                              onClick={() => onSwap(plan, alt)}
                              className="flex-shrink-0 inline-flex items-center px-2.5 py-1.5 bg-blue-600 text-white text-xs rounded hover:bg-blue-700"
                            >
                              <ArrowsRightLeftIcon className="h-3.5 w-3.5 mr-1" />
                              改成這個
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {indoor.length > 0 && (
            <p className="text-xs text-gray-600 text-left">
              <span className="font-semibold text-green-700">室內行程，下雨也沒關係：</span>
              {indoor.map((i) => i.title).join('、')}
            </p>
          )}
          {unknown.length > 0 && (
            <p className="text-xs text-gray-500 text-left">無法判斷是否在戶外：{unknown.map((i) => i.title).join('、')}</p>
          )}
          {!result.ai_used && (
            <p className="text-xs text-gray-500 text-left">AI 說明暫時無法使用，以上是依 Google 地點類型判斷的結果。</p>
          )}
          <p className="text-xs text-gray-500 text-left">
            雨天備案只是規劃參考。「改成這個」會把行程換成備案（時間不變），按「Save Itinerary」後才會儲存；換了可以復原。
          </p>
        </>
      )}
    </div>
  );
};

export default RainPlanPanel;
