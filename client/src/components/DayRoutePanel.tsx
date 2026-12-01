import React, { useState } from 'react';
import {
  ArrowPathIcon,
  CheckCircleIcon,
  CheckIcon,
  ExclamationTriangleIcon,
  HomeIcon,
  LockClosedIcon,
  LockOpenIcon,
  MapIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { DayRouteResult, formatMinutes, MODE_LABELS, RouteLeg, RoutePlan } from '../services/dayRoute';

export type RouteView = 'suggested' | 'current';

interface DayRoutePanelProps {
  day: number;
  status: 'loading' | 'done' | 'error';
  result?: DayRouteResult;
  error?: string;
  isStale: boolean;
  applied: boolean;
  view: RouteView;
  onViewChange: (view: RouteView) => void;
  onApply: () => void;
  onRerun: (lockedItemIds?: string[]) => void;
  onClose: () => void;
}

const LOADING_STEPS = ['查每個地點這天的營業時間', '用 Google 算出每兩個地點之間的交通時間', '試過所有順序，找出最順的走法'];

const legLabel = (leg: RouteLeg) => `${MODE_LABELS[leg.mode] || leg.mode} ${leg.minutes} 分${leg.estimated ? '（估計）' : ''}`;

const DayRoutePanel: React.FC<DayRoutePanelProps> = ({
  day,
  status,
  result,
  error,
  isStale,
  applied,
  view,
  onViewChange,
  onApply,
  onRerun,
  onClose,
}) => {
  // Locks the user changed in this panel, not yet sent to the server
  const [locks, setLocks] = useState<Record<string, boolean>>({});
  const serverLocked = new Set(result?.locked_item_ids || []);
  const skipped = new Set(result?.skipped_item_ids || []);
  const isLocked = (id: string) => (id in locks ? locks[id] : serverLocked.has(id));
  const suggested = result?.suggested;
  const plan: RoutePlan | undefined = result && (view === 'suggested' && suggested ? suggested : result.current);

  const changedCount = Object.keys(locks).filter((id) => locks[id] !== serverLocked.has(id)).length;

  // Every re-run keeps the locks as they are shown, including changes not sent yet
  const rerun = () => {
    if (!result) { onRerun(); return; }
    const ids = [...result.locked_item_ids, ...result.movable_item_ids].filter((id) => isLocked(id) && !skipped.has(id));
    setLocks({});
    onRerun(ids);
  };

  const renderStops = (p: RoutePlan) => {
    const legTo: Record<string, RouteLeg> = {};
    p.legs.forEach((leg) => { legTo[leg.to_id] = leg; });
    // The way back to the hotel (its id is the start point's when both are the same hotel)
    const last = p.legs[p.legs.length - 1];
    const endLeg = last && [result?.end_point?.id, result?.start_point?.id].includes(last.to_id) ? last : undefined;
    let n = 0;
    return (
      <ol className="space-y-1 text-left">
        {result?.start_point && (
          <li className="flex items-center text-xs text-gray-600">
            <HomeIcon className="h-4 w-4 mr-2 text-purple-600 flex-shrink-0" />
            從 {result.start_point.title} 出發
          </li>
        )}
        {p.stops.map((s) => {
          const leg = legTo[s.item_id];
          const canLock = result!.movable_item_ids.includes(s.item_id) || (serverLocked.has(s.item_id) && !skipped.has(s.item_id) && s.lat != null);
          const transportish = serverLocked.has(s.item_id) && !canLock;
          const locked = isLocked(s.item_id);
          if (s.lat != null) n += 1;
          return (
            <React.Fragment key={s.item_id}>
              {leg && <li className="pl-8 text-[11px] text-gray-500">↓ {legLabel(leg)}</li>}
              <li className="flex items-center gap-2 rounded-md border border-gray-200 bg-white px-2 py-1.5">
                <span className={`w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center flex-shrink-0 ${s.lat != null ? 'bg-blue-600 text-white' : 'bg-gray-200 text-gray-600'}`}>
                  {s.lat != null ? n : '·'}
                </span>
                <span className="text-xs font-mono text-gray-700 w-20 flex-shrink-0">{s.time}–{s.end}</span>
                <span className="text-sm text-gray-900 flex-1 min-w-0 truncate">{s.title}</span>
                {s.note && <span className="text-[11px] text-amber-700 whitespace-nowrap">{s.note}</span>}
                {canLock ? (
                  <button
                    onClick={() => setLocks({ ...locks, [s.item_id]: !locked })}
                    className={`p-1 rounded ${locked ? 'text-gray-700 bg-gray-100' : 'text-gray-400 hover:text-gray-600'}`}
                    title={locked ? '時間固定（點一下讓它可以調整）' : '可以調整（點一下固定時間）'}
                    aria-label={locked ? `解除固定 ${s.title}` : `固定 ${s.title} 的時間`}
                  >
                    {locked ? <LockClosedIcon className="h-4 w-4" /> : <LockOpenIcon className="h-4 w-4" />}
                  </button>
                ) : (
                  transportish && <LockClosedIcon className="h-4 w-4 text-gray-300 flex-shrink-0" aria-label="固定" />
                )}
              </li>
            </React.Fragment>
          );
        })}
        {result?.end_point && endLeg && <li className="pl-8 text-[11px] text-gray-500">↓ {legLabel(endLeg)}</li>}
        {result?.end_point && (
          <li className="flex items-center text-xs text-gray-600">
            <HomeIcon className="h-4 w-4 mr-2 text-purple-600 flex-shrink-0" />
            回到 {result.end_point.title}{p.ends_at ? `（約 ${p.ends_at}）` : ''}
          </li>
        )}
      </ol>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="text-left">
          <h3 className="text-md font-medium text-gray-900 flex items-center">
            <MapIcon className="h-5 w-5 mr-2 text-blue-600 flex-shrink-0" />
            建議路徑 · Day {day}
          </h3>
          {result?.date && <p className="text-xs text-gray-500 mt-1">{result.date}（{result.weekday}）</p>}
        </div>
        <div className="flex items-center space-x-1">
          {status !== 'loading' && (
            <button onClick={rerun} className="p-2 text-gray-500 hover:text-blue-600 border border-gray-200 rounded-md" aria-label="重新排列" title="重新排列">
              <ArrowPathIcon className="h-4 w-4" />
            </button>
          )}
          <button onClick={onClose} className="p-2 text-gray-500 hover:text-gray-700 border border-gray-200 rounded-md" aria-label="關閉建議路徑，回到地點搜尋" title="關閉">
            <XMarkIcon className="h-4 w-4" />
          </button>
        </div>
      </div>

      {status === 'loading' && (
        <div className="space-y-3">
          <div className="flex items-center text-sm text-gray-700">
            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-500 mr-2"></div>
            正在找最順的路線…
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
          <p className="text-sm text-red-700">{error || '建議路徑產生失敗，請稍後再試。'}</p>
          <button onClick={() => onRerun()} className="mt-2 px-3 py-1 bg-blue-600 text-white text-xs rounded hover:bg-blue-700">重試</button>
        </div>
      )}

      {status === 'done' && result && plan && (
        <>
          {isStale && !applied && (
            <div className="p-2 rounded-md bg-gray-50 border border-gray-200 text-xs text-gray-600 text-left flex items-center justify-between gap-2">
              <span>行程已經變更，結果可能不是最新的。</span>
              <button onClick={rerun} className="text-blue-600 hover:text-blue-800 font-medium whitespace-nowrap">重新排列</button>
            </div>
          )}

          {suggested ? (
            <div className="p-3 rounded-lg border border-blue-200 bg-blue-50 text-left space-y-2">
              <p className="text-sm text-blue-900">
                交通時間 <span className="line-through text-blue-700/70">{formatMinutes(result.current.travel_minutes)}</span>
                {' → '}
                <span className="font-semibold">{formatMinutes(suggested.travel_minutes)}</span>
                {result.saved_minutes > 0 && <span className="ml-1">（省 {formatMinutes(result.saved_minutes)}）</span>}
              </p>
              {result.current.problems.length > suggested.problems.length && (
                <p className="text-xs text-blue-800">也一併解決 {result.current.problems.length - suggested.problems.length} 個時間問題。</p>
              )}
              {applied ? (
                <p className="text-sm text-green-700 flex items-center"><CheckIcon className="h-4 w-4 mr-1" />已套用建議順序</p>
              ) : (
                <button onClick={onApply} className="px-3 py-1.5 bg-blue-600 text-white text-sm rounded hover:bg-blue-700">
                  套用建議順序
                </button>
              )}
            </div>
          ) : (
            <div className={`p-3 rounded-lg border text-left flex items-start ${result.current.problems.length ? 'border-amber-200 bg-amber-50' : 'border-green-200 bg-green-50'}`}>
              {result.current.problems.length
                ? <ExclamationTriangleIcon className="h-5 w-5 text-amber-600 mr-2 flex-shrink-0" />
                : <CheckCircleIcon className="h-5 w-5 text-green-600 mr-2 flex-shrink-0" />}
              <div>
                <p className={`text-sm ${result.current.problems.length ? 'text-amber-800' : 'text-green-800'}`}>{result.message}</p>
                <p className="text-xs text-gray-600 mt-1">目前交通時間約 {formatMinutes(result.current.travel_minutes)}。</p>
              </div>
            </div>
          )}

          {suggested && (
            <div className="flex"><div className="inline-flex rounded-md border border-gray-200 p-0.5 text-xs">
              {(['suggested', 'current'] as RouteView[]).map((v) => (
                <button
                  key={v}
                  onClick={() => onViewChange(v)}
                  className={`px-3 py-1 rounded ${view === v ? 'bg-blue-600 text-white' : 'text-gray-600 hover:bg-gray-50'}`}
                >
                  {v === 'suggested' ? '建議順序' : '目前順序'}
                </button>
              ))}
            </div></div>
          )}

          {plan.problems.length > 0 && (
            <ul className="text-xs text-amber-800 space-y-0.5 text-left">
              {plan.problems.map((p) => <li key={p}>⚠ {p}</li>)}
            </ul>
          )}

          {changedCount > 0 && (
            <div className="p-2 rounded-md border border-blue-300 bg-white flex items-center justify-between gap-2 text-left">
              <span className="text-xs text-gray-700">改了 {changedCount} 個行程的固定設定，重新排列後才會生效。</span>
              <button onClick={rerun} className="px-3 py-1 bg-blue-600 text-white text-xs rounded hover:bg-blue-700 whitespace-nowrap">
                重新排列
              </button>
            </div>
          )}

          {renderStops(plan)}

          <div className="space-y-1 text-xs text-gray-500 text-left">
            <p>🔒 的行程時間不會變動。用餐預設固定，交通一定固定；點鎖頭可以改。</p>
            {!result.start_point && !result.end_point && <p>這天和前一晚沒有設定住宿位置，所以沒有算進往返飯店的交通。</p>}
            {result.skipped_item_ids.length > 0 && <p>有 {result.skipped_item_ids.length} 個行程沒有地點資料，維持原本的時間。</p>}
            <p>套用只會修改畫面上的行程，按「Save Itinerary」後才會儲存；可以復原。</p>
          </div>
        </>
      )}
    </div>
  );
};

export default DayRoutePanel;
