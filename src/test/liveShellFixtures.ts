import { http, HttpResponse } from 'msw';
import type { components } from '../api/generated/schema';
import { BASE_URL } from './apiFixtures';

type S = components['schemas'];

/** Older servers lack this one endpoint. Live TV tests register their own answer after setup. */
export const noTVEndpoint = (origin = BASE_URL) =>
  http.get(`${origin}/api/v2/tv/capabilities`, () => new HttpResponse(null, { status: 404 }));

export function tvCapabilities(overrides: Partial<S['TVCapabilities']> = {}): S['TVCapabilities'] {
  return {
    allowed: true,
    state: 'available',
    home_rows: false,
    supported_modes: ['live', 'scheduled'],
    live_stall_reports: false,
    live_hevc: false,
    timeshift_window_seconds: 0,
    revision: 'r1',
    ...overrides,
  };
}

export function tvRow(id: string, overrides: Partial<S['TVHomeRow']> = {}): S['TVHomeRow'] {
  return {
    id,
    title: id,
    after: null,
    available: true,
    hidden: false,
    own: false,
    source: 'favorites',
    item_limit: 2,
    ...overrides,
  };
}

export function onNow(overrides: Partial<S['TVOnNow']> = {}): S['TVOnNow'] {
  const start_at = '2026-12-27T09:00:00Z';
  const channel: S['TVChannel'] = {
    id: 'one',
    number: '7',
    name: 'Local',
    mode: 'live',
    tags: [],
    favorite: true,
    listed: true,
  };
  const program: S['TVProgram'] = {
    id: 'p',
    title: 'Morning Report',
    channel_id: channel.id,
    start_at,
    end_at: '2026-12-27T10:00:00Z',
    categories: [],
    is_live: true,
    is_new: true,
    image_url: '/art/news',
  };
  return {
    lineup_revision: 'l1',
    server_time: '2026-12-27T09:15:00Z',
    timezone: 'UTC',
    utc_offsets: [{ from: start_at, utc_offset_seconds: 0 }],
    items: [
      {
        channel,
        now: { program },
        next: { program: { ...program, id: 'next', title: 'Weather' } },
      },
      {
        channel: { ...channel, id: 'two', number: '8', name: 'Music', logo_url: '/art/music' },
        now: {
          program: {
            ...program,
            id: 'music',
            channel_id: 'two',
            title: 'Music',
            listing: 'none',
            image_url: undefined,
          },
        },
      },
    ],
    page: { has_more: true, next_cursor: 'more' },
    ...overrides,
  };
}
