import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from 'react-query';
import {
  ArrowDownTrayIcon,
  ArrowLeftIcon,
  BuildingOfficeIcon,
  CalendarDaysIcon,
  ClockIcon,
  MapPinIcon,
} from '@heroicons/react/24/outline';
import { collaborationService } from '../services/collaboration';
import {
  buildSheetDays,
  formatSheetDate,
  itinerarySheetService,
  SheetDay,
  SheetItem,
  SheetPhoto,
  photosVersion,
} from '../services/itinerarySheet';

const TRANSPORT_ICON: Record<string, string> = { flight: '✈️', bus: '🚌', train: '🚆' };
const PRINT_IMAGE_WAIT_MS = 6000;

const Photo: React.FC<{ photo?: SheetPhoto; alt: string; eager: boolean; className: string }> = ({ photo, alt, eager, className }) =>
  photo ? (
    <div className={`relative overflow-hidden bg-gray-100 ${className}`}>
      <img src={photo.url} alt={alt} loading={eager ? 'eager' : 'lazy'} className="absolute inset-0 w-full h-full object-cover" />
      {photo.attribution && (
        <span className="absolute bottom-0 right-0 px-1.5 py-0.5 text-[10px] leading-tight text-white bg-black/50">
          © {photo.attribution}
        </span>
      )}
    </div>
  ) : null;

const TransportCard: React.FC<{ item: SheetItem }> = ({ item }) => {
  const t = item.transport!;
  const nextDay = t.departDate && t.arriveDate && t.arriveDate > t.departDate;
  return (
    <div className="rounded-xl border border-blue-100 bg-blue-50 p-4 break-inside-avoid text-left">
      <div className="flex items-center gap-2 text-sm font-semibold text-blue-900">
        <span aria-hidden>{TRANSPORT_ICON[item.kind]}</span>
        {t.label || item.title}
        {t.duration && <span className="ml-auto text-xs font-normal text-blue-700">{t.duration}</span>}
      </div>
      <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
        <div>
          <p className="text-lg font-bold text-gray-900">{t.departTime || '—'}</p>
          <p className="text-xs text-gray-600 truncate">{t.from}</p>
        </div>
        <span className="text-blue-400">→</span>
        <div className="text-right">
          <p className="text-lg font-bold text-gray-900">
            {t.arriveTime || '—'}
            {nextDay && <sup className="ml-0.5 text-xs text-blue-700">+1</sup>}
          </p>
          <p className="text-xs text-gray-600 truncate">{t.to}</p>
        </div>
      </div>
      {t.reference && <p className="mt-2 text-xs text-gray-600">訂位代號：{t.reference}</p>}
    </div>
  );
};

const ActivityCard: React.FC<{ item: SheetItem; photo?: SheetPhoto; eager: boolean }> = ({ item, photo, eager }) => (
  <div className="rounded-xl border border-gray-200 bg-white shadow-sm print:shadow-none overflow-hidden break-inside-avoid sm:flex text-left">
    <Photo photo={photo} alt={item.title} eager={eager} className="h-40 sm:h-auto sm:w-44 sm:flex-shrink-0" />
    <div className="p-4 space-y-1.5 min-w-0">
      <h4 className="text-base font-semibold text-gray-900">{item.title}</h4>
      {item.durationText && (
        <p className="text-xs text-gray-600 flex items-center">
          <ClockIcon className="h-3.5 w-3.5 mr-1 flex-shrink-0" />
          {item.time}{item.endTime ? `–${item.endTime}` : ''} · {item.durationText}
        </p>
      )}
      {item.address && (
        <a href={item.mapsUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-700 hover:underline flex items-start">
          <MapPinIcon className="h-3.5 w-3.5 mr-1 mt-0.5 flex-shrink-0" />
          <span className="break-words">{item.address}</span>
        </a>
      )}
      {item.notes && <p className="text-sm text-gray-700 bg-gray-50 rounded-md px-2 py-1 whitespace-pre-line">{item.notes}</p>}
    </div>
  </div>
);

// In the PDF the cover + overview is page 1 and every day starts on a new page
const DaySection: React.FC<{ day: SheetDay; photos: Record<string, SheetPhoto>; eager: boolean }> = ({ day, photos, eager }) => (
  <section id={`day-${day.dayNumber}`} className="space-y-4 print:break-before-page">
    <div className="flex items-end gap-3 border-b-2 border-blue-600 pb-2">
      <span className="inline-flex items-center justify-center rounded-lg bg-blue-600 px-3 py-1 text-white text-lg font-bold">
        Day {day.dayNumber}
      </span>
      <span className="text-lg font-semibold text-gray-800">{formatSheetDate(day.date)}</span>
    </div>
    {day.notes && (
      <p className="text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-left whitespace-pre-line">{day.notes}</p>
    )}

    {day.items.length === 0 ? (
      <p className="text-sm text-gray-500 text-left">自由活動</p>
    ) : (
      <ol className="space-y-4">
        {day.items.map((item, index) => (
          <li key={item.key} className="grid grid-cols-[3.25rem_1rem_minmax(0,1fr)] gap-x-2 sm:grid-cols-[4rem_1.25rem_minmax(0,1fr)] break-inside-avoid">
            <div className="text-right pt-3">
              <p className="text-sm font-bold text-gray-900">{item.time || '—'}</p>
              {item.endTime && <p className="text-[11px] text-gray-500">{item.endTime}</p>}
            </div>
            <div className="relative flex justify-center">
              <span className={`absolute top-0 bottom-0 w-px bg-gray-200 ${index === day.items.length - 1 ? 'h-5' : ''}`}></span>
              <span className={`relative mt-4 h-3 w-3 rounded-full ring-4 ring-white ${item.kind === 'activity' ? 'bg-blue-600' : 'bg-blue-300'}`}></span>
            </div>
            <div className="pb-1 min-w-0">
              {item.kind === 'activity' ? (
                <ActivityCard item={item} photo={item.placeId ? photos[item.placeId] : undefined} eager={eager} />
              ) : (
                <TransportCard item={item} />
              )}
            </div>
          </li>
        ))}
      </ol>
    )}

    {day.hotels.map((hotel) => (
      <div key={hotel.key} className="rounded-xl border border-purple-200 bg-purple-50 p-3 flex items-start gap-2 break-inside-avoid text-left">
        <BuildingOfficeIcon className="h-5 w-5 text-purple-600 flex-shrink-0 mt-0.5" />
        <div className="min-w-0">
          <p className="text-xs font-semibold text-purple-700">今晚住宿</p>
          <p className="text-sm font-semibold text-gray-900">{hotel.title}</p>
          {hotel.address && (
            <a href={hotel.mapsUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-700 hover:underline break-words">
              {hotel.address}
            </a>
          )}
        </div>
      </div>
    ))}
  </section>
);

const ItinerarySheetPage: React.FC = () => {
  const { token } = useParams<{ token: string }>();
  const [searchParams] = useSearchParams();
  const password = searchParams.get('password') || undefined;
  const [printing, setPrinting] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);

  const { data: trip, isLoading, error } = useQuery(
    ['sharedTripSheet', token, password],
    () => collaborationService.getSharedTrip(token!, password),
    { enabled: !!token, retry: false }
  );
  const days = useMemo(() => (trip ? buildSheetDays(trip) : []), [trip]);
  const version = useMemo(() => photosVersion(days), [days]);
  const { data: photos = {} } = useQuery(
    ['sharedTripSheetPhotos', token, password, version],
    () => itinerarySheetService.getPhotos(token!, password, version),
    { enabled: !!trip, retry: false, staleTime: 30 * 60 * 1000 }
  );
  const coverPhoto = useMemo(() => {
    for (const day of days) {
      for (const item of day.items) {
        if (item.placeId && photos[item.placeId]) return photos[item.placeId];
      }
    }
    return undefined;
  }, [days, photos]);
  const activityCount = days.reduce((n, d) => n + d.items.filter((i) => i.kind === 'activity').length, 0);

  useEffect(() => {
    if (trip?.title) document.title = `${trip.title} 行程表`;
  }, [trip?.title]);

  useEffect(() => {
    if (!printing) return;
    // Wait for every photo (lazy ones are now eager) so the PDF isn't missing images
    const images = Array.from(sheetRef.current?.querySelectorAll('img') || []);
    const loaded = Promise.all(images.map((img) => (img.complete ? Promise.resolve() : new Promise<void>((resolve) => {
      img.addEventListener('load', () => resolve(), { once: true });
      img.addEventListener('error', () => resolve(), { once: true });
    }))));
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, PRINT_IMAGE_WAIT_MS));
    let cancelled = false;
    Promise.race([loaded, timeout]).then(() => {
      if (cancelled) return;
      window.print();
      setPrinting(false);
    });
    return () => { cancelled = true; };
  }, [printing]);

  const backToShare = `/shared/${token}${password ? `?password=${encodeURIComponent(password)}` : ''}`;

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500"></div>
      </div>
    );
  }
  if (error || !trip) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-gray-50 px-4 text-center">
        <p className="text-gray-700 mb-4">
          {/password/i.test((error as any)?.message || '')
            ? '這個行程表有密碼保護，請從分享頁輸入密碼後再開啟。'
            : '找不到這個行程表，分享連結可能已失效。'}
        </p>
        <Link to={backToShare} className="text-blue-600 hover:underline">回到分享頁</Link>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 print:bg-white" style={{ WebkitPrintColorAdjust: 'exact', printColorAdjust: 'exact' } as React.CSSProperties}>
      <style>{'@page { size: A4; margin: 12mm; }'}</style>

      {/* Toolbar - screen only */}
      <div className="sticky top-0 z-10 bg-white/90 backdrop-blur border-b print:hidden">
        <div className="max-w-3xl mx-auto px-4 py-2 flex items-center justify-between">
          <Link to={backToShare} className="inline-flex items-center text-sm text-gray-600 hover:text-gray-900">
            <ArrowLeftIcon className="h-4 w-4 mr-1" />
            行程頁
          </Link>
          <button
            onClick={() => setPrinting(true)}
            disabled={printing}
            className="inline-flex items-center px-3 py-1.5 bg-blue-600 text-white text-sm font-medium rounded-md hover:bg-blue-700 disabled:opacity-60"
          >
            <ArrowDownTrayIcon className="h-4 w-4 mr-1.5" />
            {printing ? '準備中…' : '下載 PDF'}
          </button>
        </div>
      </div>

      <div ref={sheetRef} className="max-w-3xl mx-auto px-4 py-6 print:p-0 space-y-8">
        {/* Cover */}
        <header className="relative overflow-hidden rounded-2xl h-56 sm:h-72 text-left break-inside-avoid">
          {coverPhoto ? (
            <img src={coverPhoto.url} alt={trip.destination} className="absolute inset-0 w-full h-full object-cover" />
          ) : (
            <div className="absolute inset-0 bg-gradient-to-br from-blue-600 to-indigo-700"></div>
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/30 to-transparent"></div>
          <div className="absolute bottom-0 left-0 right-0 p-5 sm:p-7 text-white">
            <p className="text-xs sm:text-sm uppercase tracking-widest text-white/80 flex items-center">
              <MapPinIcon className="h-4 w-4 mr-1" />
              {trip.destination}
            </p>
            <h1 className="mt-1 text-2xl sm:text-4xl font-bold leading-tight">{trip.title}</h1>
            <p className="mt-2 text-sm sm:text-base text-white/90 flex items-center">
              <CalendarDaysIcon className="h-4 w-4 mr-1.5" />
              {formatSheetDate(days[0]?.date || null)} – {formatSheetDate(days[days.length - 1]?.date || null)} · {days.length} 天
              {activityCount > 0 && ` · ${activityCount} 個景點`}
            </p>
          </div>
          {coverPhoto?.attribution && (
            <span className="absolute top-2 right-2 px-1.5 py-0.5 text-[10px] text-white bg-black/40 rounded">© {coverPhoto.attribution}</span>
          )}
        </header>

        {trip.description && <p className="text-gray-700 text-left whitespace-pre-line">{trip.description}</p>}

        {/* Overview */}
        <nav className="grid grid-cols-1 sm:grid-cols-2 gap-2 break-inside-avoid">
          {days.map((day) => {
            const activities = day.items.filter((i) => i.kind === 'activity');
            const highlights = (activities.length ? activities : day.items).slice(0, 3).map((i) => i.transport?.label || i.title);
            return (
              <a
                key={day.dayNumber}
                href={`#day-${day.dayNumber}`}
                className="flex items-start gap-3 rounded-lg border border-gray-200 bg-white p-3 hover:border-blue-300 text-left"
              >
                <span className="flex-shrink-0 rounded-md bg-blue-50 px-2 py-0.5 text-sm font-bold text-blue-700">D{day.dayNumber}</span>
                <span className="min-w-0">
                  <span className="block text-xs text-gray-500">{formatSheetDate(day.date)}</span>
                  <span className="block text-sm text-gray-800 truncate">{highlights.length ? highlights.join('、') : '自由活動'}</span>
                </span>
              </a>
            );
          })}
        </nav>

        {days.map((day) => (
          <DaySection key={day.dayNumber} day={day} photos={photos} eager={printing} />
        ))}

        <footer className="pt-4 border-t text-xs text-gray-500 text-center">
          由 Trip Diary 製作 · 地點照片來自 Google
        </footer>
      </div>
    </div>
  );
};

export default ItinerarySheetPage;
