// The pure helpers under test don't need the HTTP client (axios ESM isn't transformed by CRA's Jest)
jest.mock('./api', () => ({ __esModule: true, default: {} }));

import { photosVersion, buildSheetDays, formatSheetDate, formatStay } from './itinerarySheet';

const PID = 'ChIJ8T1GpMGOGGARDYGSgpooDWw';
const trip = {
  start_date: '2026-12-05',
  end_date: '2026-12-07',
  dayNotes: [{ day: 2, notes: '早點出門' }],
  itinerary: [
    { day: 2, start_time: '13:00', custom_title: '上野公園', estimated_duration: 90, place: { place_id: PID, address: '台東區' } },
    { day: 2, start_time: '09:00', custom_title: '淺草寺', estimated_duration: 60, place: { place_id: 'place_123', name: '淺草寺' }, notes: '早上人少' },
    { day: 1, start_time: '07:10', flightInfo: { airline: 'BR', flightNumber: '198', duration: '3h 30m',
      departure: { airportCode: 'TPE', time: '02:40', date: '2026-12-05' }, arrival: { airportCode: 'NRT', time: '07:10', date: '2026-12-05' } } },
    { day: 1, type: 'accommodation', start_time: '15:00', custom_title: '上野飯店', hotelInfo: { name: '上野飯店', address: '台東區 1-1' } },
    { day: 1, type: 'accommodation', start_time: '15:00', custom_title: '上野飯店', hotelInfo: { name: '上野飯店', address: '台東區 1-1' } },
    { day: 9, start_time: '10:00', custom_title: 'outside the trip' },
  ],
};

describe('buildSheetDays', () => {
  const days = buildSheetDays(trip);

  it('makes one section per trip day, including empty days', () => {
    expect(days.map(d => d.dayNumber)).toEqual([1, 2, 3]);
    expect(formatSheetDate(days[0].date)).toBe('12/5（六）');
    expect(days[2].items).toEqual([]);
    expect(days[1].notes).toBe('早點出門');
  });

  it('sorts activities by time with end time, stay and map link', () => {
    const [first, second] = days[1].items;
    expect([first.title, second.title]).toEqual(['淺草寺', '上野公園']);
    expect(second).toMatchObject({ kind: 'activity', time: '13:00', endTime: '14:30', durationText: '停留 1 小時 30 分', placeId: PID });
    expect(second.mapsUrl).toContain(`query_place_id=${PID}`);
    expect(first.placeId).toBeUndefined();          // fake place ids get no photo lookup
    expect(first.notes).toBe('早上人少');
  });

  it('keeps transport details and lists each hotel once per day', () => {
    expect(days[0].items[0]).toMatchObject({ kind: 'flight', transport: { label: 'BR 198', from: 'TPE', to: 'NRT', departTime: '02:40', arriveTime: '07:10' } });
    expect(days[0].hotels.map(h => h.title)).toEqual(['上野飯店']);
  });
});

it('shows only tonight\'s hotel, not the one checked out of that day', () => {
  const hotel = (day: number, name: string, time: string) =>
    ({ day, type: 'accommodation', start_time: time, custom_title: name, hotelInfo: { name } });
  const days = buildSheetDays({
    start_date: '2027-04-01', end_date: '2027-04-04',
    itinerary: [hotel(1, 'A', '15:00'), hotel(2, 'A', '15:00'), hotel(3, 'A', '10:00'), hotel(3, 'B', '15:00'), hotel(4, 'B', '10:00')],
  });
  expect(days.map((d) => d.hotels.map((h) => h.title))).toEqual([['A'], ['A'], ['B'], []]);
});

it('formats stays', () => {
  expect(formatStay(45)).toBe('45 分鐘');
  expect(formatStay(120)).toBe('2 小時');
});

it('photo list version changes when places change, not when they move', () => {
  const sheet = (ids: string[]) => buildSheetDays({
    start_date: '2027-04-01', end_date: '2027-04-02',
    itinerary: ids.map((pid, i) => ({ day: 1 + (i % 2), start_time: `1${i}:00`, custom_title: pid, place: { place_id: pid } })),
  });
  const a = 'ChIJaaaaaaaaaaaaaaaaaaaaaaa', b = 'ChIJbbbbbbbbbbbbbbbbbbbbbbb', c = 'ChIJccccccccccccccccccccccc';
  expect(photosVersion(sheet([a, b]))).toBe(photosVersion(sheet([b, a])));
  expect(photosVersion(sheet([a, b]))).not.toBe(photosVersion(sheet([a, b, c])));
});
