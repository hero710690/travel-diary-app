import React, { useState } from 'react';
import {
  ArrowPathIcon,
  ArrowsRightLeftIcon,
  BuildingOffice2Icon,
  CheckCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GlobeAsiaAustraliaIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { HealthCheckAction, HealthCheckIssue, HealthSeverity, SEVERITY_STYLES } from '../services/healthCheck';
import { CityStay, formatDayRange, TripCheckResult, TripIssue } from '../services/tripCheck';
import { IssueCard, IssueResolution } from './TripHealthCheckPanel';

interface TripCheckPanelProps {
  status: 'loading' | 'done' | 'error';
  result?: TripCheckResult;
  error?: string;
  resolutions: Record<string, IssueResolution>;
  isStale: boolean;
  focusedIssueId?: string | null;
  onApply: (issue: HealthCheckIssue, action: HealthCheckAction) => void;
  onIgnore: (issue: HealthCheckIssue) => void;
  onFocus: (issue: HealthCheckIssue) => void;
  onRerun: () => void;
  onClose: () => void;
}

const LOADING_STEPS = ['依景點位置把行程分成各個城市', '逐天檢查營業時間與交通時間', '檢查同一城市的幾天怎麼安排比較順', '檢查城市之間的移動與住宿'];

const formatDate = (iso?: string | null) => {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? `${Number(m[1])}/${Number(m[2])}` : '';
};

const countBySeverity = (issues: TripIssue[]) =>
  issues.reduce<Record<HealthSeverity, number>>((acc, i) => ({ ...acc, [i.severity]: acc[i.severity] + 1 }), { error: 0, warning: 0, info: 0 });

const SeverityPills: React.FC<{ issues: TripIssue[] }> = ({ issues }) => {
  const counts = countBySeverity(issues);
  return (
    <span className="flex flex-wrap gap-1">
      {(Object.keys(counts) as HealthSeverity[])
        .filter((s) => counts[s] > 0)
        .map((s) => (
          <span key={s} className={`px-1.5 py-0.5 rounded-full border text-[11px] font-medium ${SEVERITY_STYLES[s].badge}`}>
            {counts[s]} {SEVERITY_STYLES[s].label}
          </span>
        ))}
    </span>
  );
};

const TripCheckPanel: React.FC<TripCheckPanelProps> = ({
  status,
  result,
  error,
  resolutions,
  isStale,
  focusedIssueId,
  onApply,
  onIgnore,
  onFocus,
  onRerun,
  onClose,
}) => {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const open = (issues: TripIssue[]) => issues.filter((i) => !resolutions[i.id]);
  const cities = result?.cities || [];
  const connections = open(result?.connections || []);
  const totalOpen = cities.reduce((n, c) => n + open(c.issues).length, 0) + connections.length;
  const handled = [...cities.flatMap((c) => c.issues), ...(result?.connections || [])].filter((i) => resolutions[i.id]);

  const renderIssues = (issues: TripIssue[]) => (
    <div className="space-y-3">
      {issues.map((issue) => (
        <IssueCard
          key={issue.id}
          issue={issue}
          label={issue.day ? `Day ${issue.day}` : undefined}
          focused={focusedIssueId === issue.id}
          onApply={onApply}
          onIgnore={onIgnore}
          onFocus={onFocus}
        />
      ))}
    </div>
  );

  const renderCity = (city: CityStay) => {
    const issues = open(city.issues);
    const isCollapsed = collapsed[city.key];
    return (
      <div key={city.key} className="rounded-lg border border-gray-200">
        <button
          onClick={() => setCollapsed({ ...collapsed, [city.key]: !isCollapsed })}
          className="w-full flex items-center justify-between gap-2 px-3 py-2 bg-gray-50 rounded-t-lg text-left"
        >
          <span className="flex items-center gap-2 min-w-0">
            {isCollapsed ? <ChevronRightIcon className="h-4 w-4 text-gray-500" /> : <ChevronDownIcon className="h-4 w-4 text-gray-500" />}
            <BuildingOffice2Icon className="h-4 w-4 text-blue-600 flex-shrink-0" />
            <span className="font-semibold text-gray-900 truncate">{city.name}</span>
            <span className="text-xs text-gray-500 whitespace-nowrap">
              {formatDayRange(city.days)}
              {city.start_date ? ` · ${formatDate(city.start_date)}${city.end_date && city.end_date !== city.start_date ? `–${formatDate(city.end_date)}` : ''}` : ''}
            </span>
          </span>
          {issues.length ? <SeverityPills issues={issues} /> : <CheckCircleIcon className="h-5 w-5 text-green-600" />}
        </button>
        {!isCollapsed && (
          <div className="p-3">
            {issues.length ? renderIssues(issues) : <p className="text-sm text-green-700 text-left">這個城市目前沒有發現問題</p>}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="text-left">
          <h3 className="text-md font-medium text-gray-900 flex items-center">
            <GlobeAsiaAustraliaIcon className="h-5 w-5 mr-2 text-blue-600 flex-shrink-0" />
            整趟健檢（依城市）
          </h3>
          {result && (
            <p className="text-xs text-gray-500 mt-1">
              {result.days_checked} 天 · {cities.map((c) => c.name).join(' → ')}
            </p>
          )}
        </div>
        <div className="flex items-center space-x-1">
          {status !== 'loading' && (
            <button onClick={onRerun} className="p-2 text-gray-500 hover:text-blue-600 border border-gray-200 rounded-md" aria-label="重新檢查" title="重新檢查">
              <ArrowPathIcon className="h-4 w-4" />
            </button>
          )}
          <button onClick={onClose} className="p-2 text-gray-500 hover:text-gray-700 border border-gray-200 rounded-md" aria-label="關閉整趟健檢，回到地點搜尋" title="關閉">
            <XMarkIcon className="h-4 w-4" />
          </button>
        </div>
      </div>

      {status === 'loading' && (
        <div className="space-y-3">
          <div className="flex items-center text-sm text-gray-700">
            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-500 mr-2"></div>
            正在檢查整趟行程…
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
          <p className="text-sm text-red-700">{error || '整趟健檢失敗，請稍後再試。'}</p>
          <button onClick={onRerun} className="mt-2 px-3 py-1 bg-blue-600 text-white text-xs rounded hover:bg-blue-700">重試</button>
        </div>
      )}

      {status === 'done' && result && (
        <>
          {isStale && (
            <div className="p-2 rounded-md bg-gray-50 border border-gray-200 text-xs text-gray-600 text-left flex items-center justify-between gap-2">
              <span>行程已經變更，結果可能不是最新的。</span>
              <button onClick={onRerun} className="text-blue-600 hover:text-blue-800 font-medium whitespace-nowrap">重新檢查</button>
            </div>
          )}

          {totalOpen === 0 && (
            <div className="p-4 rounded-lg border border-green-200 bg-green-50 flex items-center text-left">
              <CheckCircleIcon className="h-6 w-6 text-green-600 mr-2 flex-shrink-0" />
              <p className="text-sm font-medium text-green-800">整趟行程目前沒有發現問題</p>
            </div>
          )}

          <div className="space-y-3">
            {cities.map(renderCity)}
          </div>

          {(result.connections.length > 0 || cities.length > 1) && (
            <div className="rounded-lg border border-gray-200">
              <div className="flex items-center justify-between gap-2 px-3 py-2 bg-gray-50 rounded-t-lg">
                <span className="flex items-center gap-2 font-semibold text-gray-900">
                  <ArrowsRightLeftIcon className="h-4 w-4 text-blue-600" />
                  城市之間的移動與住宿
                </span>
                {connections.length ? <SeverityPills issues={connections} /> : <CheckCircleIcon className="h-5 w-5 text-green-600" />}
              </div>
              <div className="p-3">
                {connections.length ? renderIssues(connections) : <p className="text-sm text-green-700 text-left">移動與住宿目前沒有發現問題</p>}
              </div>
            </div>
          )}

          {handled.length > 0 && (
            <div className="border-t border-gray-200 pt-3 space-y-1 text-left">
              <p className="text-xs font-semibold text-gray-600">已處理</p>
              {handled.map((issue) => (
                <div key={issue.id} className="flex items-center text-xs text-gray-600">
                  <CheckIcon className="h-3.5 w-3.5 text-green-600 mr-1.5 flex-shrink-0" />
                  <span className="line-through">{issue.day ? `Day ${issue.day} ` : ''}{issue.title}</span>
                  <span className="ml-1 text-gray-500">· {resolutions[issue.id] === 'applied' ? '已套用' : '已忽略'}</span>
                </div>
              ))}
            </div>
          )}

          {result.unchecked_item_ids.length > 0 && (
            <p className="text-xs text-gray-500 text-left">有 {result.unchecked_item_ids.length} 個行程沒有地點資料，無法檢查營業時間與交通時間。</p>
          )}
          {!result.ai_used && <p className="text-xs text-gray-500 text-left">AI 說明暫時無法使用，以上是系統依 Google 資料檢查的結果。</p>}
          <p className="text-xs text-gray-500 text-left">套用建議只會修改畫面上的行程，按「Save Itinerary」後才會儲存；每一步都能復原。</p>
        </>
      )}
    </div>
  );
};

export default TripCheckPanel;
