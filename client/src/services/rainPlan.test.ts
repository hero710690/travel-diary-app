// The pure helpers under test don't need the HTTP client (axios ESM isn't transformed by CRA's Jest)
jest.mock('./api', () => ({ __esModule: true, default: {} }));

import { applyRainAlternative, RainAlternative } from './rainPlan';
import { ItineraryItem } from '../types';

const park: ItineraryItem = {
  id: 'park', day: 2, time: '11:00', duration: 120, title: '上野公園', type: 'activity', userRating: 4,
  location: { name: '上野公園', address: '', coordinates: { lat: 35.71, lng: 139.77 } },
};
const other: ItineraryItem = { ...park, id: 'other', title: 'Other', time: '15:00' };
const alt: RainAlternative = {
  place_id: 'ChIJmuseum', name: '國立科學博物館', address: '上野公園 7-20', lat: 35.716, lng: 139.776, rating: 4.5,
  rating_count: 30202, type_label: '博物館', primary_type: 'museum', hours_today: '09:00–17:00', warnings: [],
  reason: '距離極近的大型室內博物館',
};

describe('applyRainAlternative', () => {
  it('swaps the place but keeps id, day, time and duration', () => {
    const next = applyRainAlternative([park, other], 'park', alt);
    expect(next[0]).toMatchObject({ id: 'park', day: 2, time: '11:00', duration: 120, title: '國立科學博物館', type: 'activity' });
    expect(next[0].location?.coordinates).toEqual({ lat: 35.716, lng: 139.776 });
    expect(next[0].place).toMatchObject({ place_id: 'ChIJmuseum', rating: 4.5, types: ['museum'] });
    expect(next[0].notes).toBe('雨天備案（原：上野公園）：距離極近的大型室內博物館');
    expect(next[0].userRating).toBeUndefined();   // the old place's rating doesn't carry over
    expect(next[1]).toBe(other);                  // other items untouched
    expect(park.title).toBe('上野公園');           // original not mutated
  });
});
