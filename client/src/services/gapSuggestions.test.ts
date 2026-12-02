// The pure helpers under test don't need the HTTP client (axios ESM isn't transformed by CRA's Jest)
jest.mock('./api', () => ({ __esModule: true, default: {} }));

import { findGaps, formatGapLength, suggestionToItem, GapSuggestion } from './gapSuggestions';
import { ItineraryItem } from '../types';

const at = { lat: 35.7, lng: 139.7 };
const item = (id: string, time: string, duration = 60, extra: Partial<ItineraryItem> = {}): ItineraryItem => ({
  id, day: 2, time, duration, title: id, type: 'activity', location: { name: id, address: '', coordinates: at }, ...extra,
});

describe('findGaps', () => {
  it('finds free slots of at least an hour between items, in time order', () => {
    const items = [item('c', '15:30'), item('a', '09:00', 120), item('b', '11:30', 90), item('x', '10:00', 60, { day: 3 })];
    expect(findGaps(items, 2).filter(g => !g.endOfDay)).toEqual([
      { key: '2-b-c', day: 2, afterItemId: 'b', beforeItemId: 'c', start: '13:00', end: '15:30', minutes: 150 },
    ]); // 11:00-11:30 is too short; day 3 ignored
  });

  it('ignores hotel stay days, needs a located neighbour and uses the transport arrival window', () => {
    const noLocation = { location: undefined };
    const items = [
      item('hotel1', '15:00', 1440, { type: 'accommodation', title: 'H', day: 1 }),
      item('hotel', '15:00', 1440, { type: 'accommodation', title: 'H' }),
      item('hotel3', '10:00', 1440, { type: 'accommodation', title: 'H', day: 3 }),
      item('p', '08:00', 60, noLocation),
      item('q', '10:00', 60, noLocation),
      item('bus', '13:00', 13800, {
        type: 'bus', location: undefined,
        busInfo: { company: 'F', busNumber: '1', duration: '2h', departure: { date: '2027-05-03', time: '11:00' }, arrival: { date: '2027-05-03', time: '13:00' } } as any,
      }),
      item('r', '15:00'),
    ];
    // p->q: neither located. q->bus: bus departs 11:00, gap 11:00-11:00 = 0. bus->r: 13:00-15:00, r located
    expect(findGaps(items, 2).filter(g => !g.endOfDay).map(g => [g.afterItemId, g.beforeItemId, g.start, g.end]))
      .toEqual([['bus', 'r', '13:00', '15:00']]);
  });

  it('a check-in splits the free time around it', () => {
    // Train arrives 10:40 (the item's own time still says the 08:00 departure), check-in 14:00, next stop 15:00
    const items = [
      item('train', '08:00', 60, {
        type: 'train', location: undefined,
        trainInfo: { company: 'OBB', trainNumber: 'RJ', duration: '2h 40m', departure: { date: '2027-05-03', time: '08:00' }, arrival: { date: '2027-05-03', time: '10:40' } } as any,
      }),
      item('checkin', '14:00', 1440, { type: 'accommodation', title: 'Apartment' }),
      item('museum', '15:00'),
    ];
    expect(findGaps(items, 2).filter(g => !g.endOfDay).map(g => [g.afterItemId, g.beforeItemId, g.start, g.end]))
      .toEqual([['train', 'checkin', '10:40', '14:00']]);   // 14:30-15:00 after check-in is too short
  });

  it('a check-out on the last day of a stay is an event too', () => {
    const items = [
      item('h1', '15:00', 1440, { type: 'accommodation', title: 'H', day: 1 }),
      item('checkout', '11:00', 1440, { type: 'accommodation', title: 'H' }),
      item('a', '09:00'),
      item('b', '14:00'),
    ];
    expect(findGaps(items, 2).filter(g => !g.endOfDay).map(g => [g.afterItemId, g.beforeItemId, g.start, g.end]))
      .toEqual([['a', 'checkout', '10:00', '11:00'], ['checkout', 'b', '11:30', '14:00']]);
  });

  it('an item that runs long covers the following short ones', () => {
    const items = [item('long', '09:00', 300), item('inside', '10:00', 30), item('next', '14:30')];
    expect(findGaps(items, 2).filter(g => !g.endOfDay)).toEqual([]); // "inside" ends 10:30 but "long" runs to 14:00
    const later = [item('long', '09:00', 300), item('inside', '10:00', 30), item('next', '15:30')];
    expect(findGaps(later, 2)[0]).toMatchObject({ afterItemId: 'long', start: '14:00', end: '15:30' });
  });
});

describe('evening slot after the last item', () => {
  it('runs until 21:00 when the day ends early', () => {
    expect(findGaps([item('a', '10:00'), item('b', '16:00', 90)], 2).find(g => g.endOfDay)).toEqual({
      key: '2-b-end', day: 2, afterItemId: 'b', beforeItemId: null, start: '17:30', end: '21:00', minutes: 210, endOfDay: true,
    });
  });

  it('ends at that night\'s hotel when it has a location', () => {
    const items = [
      item('old-hotel', '11:00', 1440, { type: 'accommodation' }),
      item('a', '10:00'),
      item('new-hotel', '15:00', 1440, { type: 'accommodation' }),
    ];
    // The 15:00 check-in splits the afternoon; the evening starts from the new hotel
    expect(findGaps(items, 2).map(g => [g.afterItemId, g.beforeItemId, g.start, g.end, !!g.endOfDay])).toEqual([
      ['old-hotel', 'new-hotel', '11:30', '15:00', false],
      ['new-hotel', 'new-hotel', '15:30', '21:00', true],
    ]);
  });

  it('is skipped when the last item ends after 20:00 or nothing has a location', () => {
    expect(findGaps([item('a', '19:30', 60)], 2).find(g => g.endOfDay)).toBeUndefined();
    expect(findGaps([item('a', '10:00', 60, { location: undefined })], 2)).toEqual([]);
  });
});

describe('suggestion helpers', () => {
  const suggestion: GapSuggestion = {
    place_id: 'ChIJabc', name: '壽壽喜園', address: '淺草', lat: 35.71, lng: 139.79, rating: 4.4, rating_count: 4106,
    type_label: '咖啡館', primary_type: 'cafe', start: '13:05', duration: 45, warnings: [], reason: '交通僅需 5 分鐘',
    from_wishlist: false,
  };

  it('turns a suggestion into a located activity with the reason in the notes', () => {
    const added = suggestionToItem(suggestion, 2);
    expect(added).toMatchObject({ day: 2, time: '13:05', duration: 45, type: 'activity', title: '壽壽喜園', notes: 'AI 推薦：交通僅需 5 分鐘' });
    expect(added.location?.coordinates).toEqual({ lat: 35.71, lng: 139.79 });
    expect(added.place).toMatchObject({ place_id: 'ChIJabc', rating: 4.4, user_ratings_total: 4106, types: ['cafe'] });
  });

  it('formats gap length', () => {
    expect(formatGapLength(150)).toBe('2 小時 30 分');
    expect(formatGapLength(120)).toBe('2 小時');
    expect(formatGapLength(45)).toBe('45 分鐘');
  });
});
