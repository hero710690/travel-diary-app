import React from 'react';
import {
  ArrowPathIcon,
  CheckCircleIcon,
  CheckIcon,
  ExclamationCircleIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  ShieldCheckIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import {
  HealthCheckAction,
  HealthCheckIssue,
  HealthCheckResult,
  HealthSeverity,
  SEVERITY_STYLES,
} from '../services/healthCheck';

export type IssueResolution = 'applied' | 'ignored';

interface TripHealthCheckPanelProps {
  day: number;
  status: 'loading' | 'done' | 'error';
  result?: HealthCheckResult;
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

const SEVERITY_ICONS: Record<HealthSeverity, React.ComponentType<React.SVGProps<SVGSVGElement>>> = {
  error: ExclamationCircleIcon,
  warning: ExclamationTriangleIcon,
  info: InformationCircleIcon,
};

/** One issue with its actions; shared by the day health check and the whole-trip check. */
export const IssueCard: React.FC<{
  issue: HealthCheckIssue;
  focused?: boolean;
  label?: string;          // e.g. "Day 2", shown before the severity
  onApply: (issue: HealthCheckIssue, action: HealthCheckAction) => void;
  onIgnore: (issue: HealthCheckIssue) => void;
  onFocus: (issue: HealthCheckIssue) => void;
}> = ({ issue, focused, label, onApply, onIgnore, onFocus }) => {
  const style = SEVERITY_STYLES[issue.severity];
  const Icon = SEVERITY_ICONS[issue.severity];
  return (
    <div
      className={`p-3 rounded-lg border text-left ${style.card} ${
        focused ? 'ring-2 ring-blue-300' : ''
      }`}
    >
      <div className="flex items-start">
        <Icon className={`h-5 w-5 mr-2 mt-0.5 flex-shrink-0 ${style.text}`} />
        <div className="flex-1 min-w-0 space-y-1">
          <span className={`text-xs font-semibold ${style.text}`}>{label ? `${label} · ` : ''}{style.label}</span>
          <button
            onClick={() => onFocus(issue)}
            className="block text-sm font-semibold text-gray-900 text-left hover:underline"
          >
            {issue.title}
          </button>
          <p className="text-sm text-gray-700">{issue.description}</p>
          {issue.sources.length > 0 && (
            <p className="text-xs text-gray-500">資料來源：{issue.sources.join('、')}</p>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            {issue.actions.map((action) => (
              <button
                key={action.label}
                onClick={() => onApply(issue, action)}
                className={
                  action.primary
                    ? 'px-3 py-1.5 bg-blue-600 text-white text-xs rounded hover:bg-blue-700'
                    : 'px-3 py-1.5 bg-white border border-gray-300 text-gray-700 text-xs rounded hover:bg-gray-50'
                }
              >
                {action.label}
              </button>
            ))}
            <button
              onClick={() => onIgnore(issue)}
              className="px-2 py-1.5 text-gray-600 text-xs hover:text-gray-800"
            >
              忽略
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const LOADING_STEPS = ['讀取這一天的行程', '查詢每個地點當天的營業時間', '計算行程之間的交通時間', '檢查路線順序並整理建議'];

const TripHealthCheckPanel: React.FC<TripHealthCheckPanelProps> = ({
  day,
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
  const issues = result?.issues || [];
  const openIssues = issues.filter((issue) => !resolutions[issue.id]);
  const handledIssues = issues.filter((issue) => resolutions[issue.id]);
  const counts = openIssues.reduce<Record<HealthSeverity, number>>(
    (acc, issue) => ({ ...acc, [issue.severity]: acc[issue.severity] + 1 }),
    { error: 0, warning: 0, info: 0 }
  );

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="text-left">
          <h3 className="text-md font-medium text-gray-900 flex items-center">
            <ShieldCheckIcon className="h-5 w-5 mr-2 text-blue-600 flex-shrink-0" />
            行程健檢 · Day {day}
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
              aria-label="重新檢查"
              title="重新檢查"
            >
              <ArrowPathIcon className="h-4 w-4" />
            </button>
          )}
          <button
            onClick={onClose}
            className="p-2 text-gray-500 hover:text-gray-700 border border-gray-200 rounded-md"
            aria-label="關閉健檢，回到地點搜尋"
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
            正在檢查 Day {day}…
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
          <p className="text-sm text-red-700">{error || '健檢失敗，請稍後再試。'}</p>
          <button onClick={onRerun} className="mt-2 px-3 py-1 bg-blue-600 text-white text-xs rounded hover:bg-blue-700">
            重試
          </button>
        </div>
      )}

      {status === 'done' && result && (
        <>
          {isStale && (
            <div className="p-2 rounded-md bg-gray-50 border border-gray-200 text-xs text-gray-600 text-left flex items-center justify-between gap-2">
              <span>行程已經變更，結果可能不是最新的。</span>
              <button onClick={onRerun} className="text-blue-600 hover:text-blue-800 font-medium whitespace-nowrap">
                重新檢查
              </button>
            </div>
          )}

          {openIssues.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {(Object.keys(counts) as HealthSeverity[])
                .filter((severity) => counts[severity] > 0)
                .map((severity) => (
                  <span
                    key={severity}
                    className={`px-2 py-0.5 rounded-full border text-xs font-medium ${SEVERITY_STYLES[severity].badge}`}
                  >
                    {counts[severity]} {SEVERITY_STYLES[severity].label}
                  </span>
                ))}
            </div>
          )}

          <div className="space-y-3">
            {openIssues.map((issue) => (
              <IssueCard
                key={issue.id}
                issue={issue}
                focused={focusedIssueId === issue.id}
                onApply={onApply}
                onIgnore={onIgnore}
                onFocus={onFocus}
              />
            ))}
          </div>

          {openIssues.length === 0 && (
            <div className="p-4 rounded-lg border border-green-200 bg-green-50 flex items-center text-left">
              <CheckCircleIcon className="h-6 w-6 text-green-600 mr-2 flex-shrink-0" />
              <p className="text-sm font-medium text-green-800">Day {day} 目前沒有發現問題</p>
            </div>
          )}

          {handledIssues.length > 0 && (
            <div className="border-t border-gray-200 pt-3 space-y-1 text-left">
              <p className="text-xs font-semibold text-gray-600">已處理</p>
              {handledIssues.map((issue) => (
                <div key={issue.id} className="flex items-center text-xs text-gray-600">
                  <CheckIcon className="h-3.5 w-3.5 text-green-600 mr-1.5 flex-shrink-0" />
                  <span className="line-through">{issue.title}</span>
                  <span className="ml-1 text-gray-500">· {resolutions[issue.id] === 'applied' ? '已套用' : '已忽略'}</span>
                </div>
              ))}
            </div>
          )}

          {result.unchecked_item_ids.length > 0 && (
            <p className="text-xs text-gray-500 text-left">
              有 {result.unchecked_item_ids.length} 個行程沒有地點資料，無法檢查營業時間與交通時間。
            </p>
          )}
          {!result.ai_used && (
            <p className="text-xs text-gray-500 text-left">AI 說明暫時無法使用，以上是系統依 Google 資料檢查的結果。</p>
          )}
          <p className="text-xs text-gray-500 text-left">
            套用建議只會修改畫面上的行程，按「Save Itinerary」後才會儲存；每一步都能復原。
          </p>
        </>
      )}
    </div>
  );
};

export default TripHealthCheckPanel;
