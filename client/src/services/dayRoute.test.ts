import { ItineraryItem } from '../types';
jest.mock('./api', () => ({ __esModule: true, default: {} }));
import { dayRoutePoints, decodePolyline, formatMinutes } from './dayRoute';

const hotel = (id: string, day: number, name: string, lat: number, time = '15:00'): ItineraryItem => ({
  id, day, time, title: name, type: 'accommodation',
  location: { name, address: '', coordinates: { lat, lng: 139 } },
});

describe('dayRoutePoints', () => {
  // Hotel A nights 1-2 (items on days 1, 2, 3), hotel B from day 3 (items on days 3, 4)
  const items = [
    hotel('a1', 1, 'Hotel A', 35.1), hotel('a2', 2, 'Hotel A', 35.1), hotel('a3', 3, 'Hotel A', 35.1, '10:00'),
    hotel('b3', 3, 'Hotel B', 35.2), hotel('b4', 4, 'Hotel B', 35.2, '10:00'),
  ];

  it('starts at last night\'s hotel and ends at tonight\'s', () => {
    expect(dayRoutePoints(items, 2)).toMatchObject({ start: { title: 'Hotel A' }, end: { title: 'Hotel A' } });
    expect(dayRoutePoints(items, 3)).toMatchObject({ start: { title: 'Hotel A' }, end: { title: 'Hotel B' } });
  });

  it('has no end on the check-out day at the end of the trip', () => {
    const { start, end } = dayRoutePoints(items, 4);
    expect(start?.title).toBe('Hotel B');
    expect(end).toBeUndefined();
  });

  it('uses tonight\'s hotel as the start on the first day', () => {
    expect(dayRoutePoints(items, 1)).toMatchObject({ start: { title: 'Hotel A' }, end: { title: 'Hotel A' } });
  });

  it('ignores hotels without a location', () => {
    const noCoords = [{ ...hotel('x', 1, 'Nowhere', 0), location: undefined }];
    expect(dayRoutePoints(noCoords, 1)).toEqual({ start: undefined, end: undefined });
  });
});

describe('decodePolyline', () => {
  it('decodes Google\'s reference example', () => {
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual([
      { lat: 38.5, lng: -120.2 },
      { lat: 40.7, lng: -120.95 },
      { lat: 43.252, lng: -126.453 },
    ]);
  });
});

it('formats minutes', () => {
  expect(formatMinutes(45)).toBe('45 分鐘');
  expect(formatMinutes(120)).toBe('2 小時');
  expect(formatMinutes(95)).toBe('1 小時 35 分');
});
