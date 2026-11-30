// The pure helpers under test don't need the HTTP client (axios ESM isn't transformed by CRA's Jest)
jest.mock('./api', () => ({ __esModule: true, default: {} }));

import { applyHealthAction, daySignature, HealthCheckAction, itemTimeWindow, parseDurationText } from './healthCheck';
import { ItineraryItem } from '../types';

const item = (id: string, time: string, day = 2, duration = 60): ItineraryItem => ({
  id, day, time, duration, title: id, type: 'activity',
});

const items = [item('a', '08:00'), item('b', '09:45'), item('c', '12:15'), item('x', '10:00', 3)];
const action = (kind: HealthCheckAction['kind'], payload: Record<string, any>): HealthCheckAction => ({
  label: kind, kind, payload, primary: true,
});

describe('applyHealthAction', () => {
  it('shift_time changes only the target item', () => {
    const next = applyHealthAction(items, action('shift_time', { item_id: 'b', time: '10:00' }));
    expect(next.map(i => i.time)).toEqual(['08:00', '10:00', '12:15', '10:00']);
    expect(items[1].time).toBe('09:45'); // original untouched
  });

  it('shift_following moves listed items by delta and clamps at end of day', () => {
    const next = applyHealthAction(items, action('shift_following', { item_ids: ['b', 'c'], delta_minutes: 20 }));
    expect(next.map(i => i.time)).toEqual(['08:00', '10:05', '12:35', '10:00']);
    const late = applyHealthAction([item('z', '23:50')], action('shift_following', { item_ids: ['z'], delta_minutes: 30 }));
    expect(late[0].time).toBe('23:59');
  });

  it('set_duration clamps to 15..1440', () => {
    expect(applyHealthAction(items, action('set_duration', { item_id: 'a', duration: 5 }))[0].duration).toBe(15);
    expect(applyHealthAction(items, action('set_duration', { item_id: 'a', duration: 90 }))[0].duration).toBe(90);
  });

  it('move_day and reorder', () => {
    expect(applyHealthAction(items, action('move_day', { item_id: 'c', day: 3 }))[2].day).toBe(3);
    const next = applyHealthAction(items, action('reorder', { times: { b: '14:45', c: '11:55' } }));
    expect(next.map(i => i.time)).toEqual(['08:00', '14:45', '11:55', '10:00']);
  });

  it('ignores invalid payloads', () => {
    expect(applyHealthAction(items, action('shift_time', { item_id: 'b', time: '9am' }))).toBe(items);
    expect(applyHealthAction(items, action('move_day', { item_id: 'b', day: 0 }))).toBe(items);
    expect(applyHealthAction(items, action('set_duration', { item_id: 'b', duration: 'x' }))).toBe(items);
    expect(applyHealthAction(items, action('shift_following', { item_ids: ['b'], delta_minutes: 'x' }))).toBe(items);
  });
});

describe('daySignature', () => {
  it('changes only when that day changes', () => {
    const base = daySignature(items, 2);
    expect(daySignature([...items].reverse(), 2)).toBe(base);
    expect(daySignature(applyHealthAction(items, action('shift_time', { item_id: 'x', time: '11:00' })), 2)).toBe(base);
    expect(daySignature(applyHealthAction(items, action('shift_time', { item_id: 'b', time: '10:00' })), 2)).not.toBe(base);
  });
});

describe('transport time windows', () => {
  const leg = (date: string, time: string) => ({ airport: 'X', airportCode: 'X', city: 'X', station: 'X', date, time });
  const flight = (info: Record<string, any>): ItineraryItem => ({
    id: 'f', day: 1, time: info.arrival.time, duration: 13800, title: 'BR 87', type: 'flight',
    flightInfo: { airline: 'BR', flightNumber: '87', ...info } as any,
  });

  it('parses free-text durations', () => {
    expect(parseDurationText('2h 30m')).toBe(150);
    expect(parseDurationText('13h')).toBe(780);
    expect(parseDurationText('45 min')).toBe(45);
    expect(parseDurationText('1h05')).toBe(65);
    expect(parseDurationText('2:30')).toBe(150);
    expect(parseDurationText('')).toBeNull();
  });

  it('ends at local arrival and starts arrival minus elapsed duration, regardless of timezones', () => {
    // TPE 23:40 -> VIE 07:10 next day (local times, 7h difference); stored duration 13800 is the old parse bug
    const overnight = flight({ departure: leg('2027-05-01', '23:40'), arrival: leg('2027-05-02', '07:10'), duration: '13h 30m' });
    expect(itemTimeWindow(overnight)).toEqual({ start: 0, end: 430 });
    // Bus Vienna 09:00 -> Budapest 11:45, same timezone, no duration text
    const bus: ItineraryItem = {
      id: 'b', day: 2, time: '11:45', duration: 1440, title: 'Flixbus', type: 'bus',
      busInfo: { company: 'Flixbus', busNumber: 'N1', departure: leg('2027-05-03', '09:00'), arrival: leg('2027-05-03', '11:45') } as any,
    };
    expect(itemTimeWindow(bus)).toEqual({ start: 540, end: 705 });
    // Lisbon 10:00 -> Madrid 13:15 local (+1h): 2h15m flight
    const lisMad = flight({ departure: leg('2027-05-04', '10:00'), arrival: leg('2027-05-04', '13:15'), duration: '2h 15m' });
    expect(itemTimeWindow(lisMad)).toEqual({ start: 660, end: 795 });
  });

  it('regular items use time + duration', () => {
    expect(itemTimeWindow(item('a', '10:00', 1, 90))).toEqual({ start: 600, end: 690 });
  });
});
