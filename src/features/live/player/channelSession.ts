import { toApiError, type SiloClient } from '../../../api/client';
import { SiloApiError } from '../../../api/problem';
import type { MessageKey } from '../../../i18n';
import { buildClientCapabilities, type ProfileProbe } from '../../../playback/deviceProfile';
import { collectProfileProbe } from '../../../playback/probe';
import type { ScheduledSlot } from './ScheduledChannelSession';
import { forgetInstallation, loadInstallation } from '../../../playback/session/startSession';
import type { S } from '../../../playback/session/types';
import { uuidV4 } from '../../../playback/uuid';

type LiveSession = S['TVLiveSession'];
// The packager can still be changing renditions after the session reports ready.
const RETRY_DELAYS = [1000, 2000, 4000, 8000, 8000];
type Recovery = { timer?: ReturnType<typeof setTimeout> };
export type ChannelState =
  | { kind: 'loading' }
  | { kind: 'error'; message: MessageKey }
  | {
      kind: 'scheduled';
      revision: number;
      item: string;
      slot: ScheduledSlot;
      program?: S['TVProgram'];
    }
  | {
      kind: 'live';
      session: LiveSession;
      url: string;
      program?: S['TVProgram'];
      refreshAt: number;
    };

export function nextListing(serverTime: string, program?: S['TVProgram']) {
  const left = program && Date.parse(program.end_at) - Date.parse(serverTime);
  return Date.now() + (left && left > 0 ? Math.min(left, 60_000) : 60_000);
}

export function liveCapabilities(
  probe: ProfileProbe,
  hevc: boolean,
  limit: number | null,
): S['TVClientCapabilities'] {
  const caps = buildClientCapabilities(probe);
  const height = Number.parseInt(caps.max_resolution!, 10);
  const result: S['TVClientCapabilities'] = {
    max_height: height,
    max_width: Math.round((height * 16) / 9),
    ...(limit ? { max_bitrate: Math.min(limit * 1000, 200_000_000) } : {}),
  };
  // Main and Main 10 must both decode as hvc1 on the actual HLS path.
  const supports = (id: string) =>
    probe.media.some(
      (row) => row.id === id && (probe.hlsJs ? row.mse : row.canPlayType === 'probably'),
    );
  if (hevc && supports('hevc-main-51') && supports('hevc-main10-51')) {
    result.video_codecs = ['hevc'];
    result.dynamic_ranges = ['hdr10', 'hlg'].filter((range) =>
      range === 'hdr10' ? caps.hdr_details?.hdr10 : caps.hdr_details?.hlg,
    );
  }
  return result;
}

function failure(type?: string, code?: string): MessageKey {
  if (code === 'conversion_too_slow') return 'live.player.busy';
  if (code === 'conversion_off') return 'live.player.conversion';
  if (code === 'repeating_clip' || type === 'repeating_clip') return 'live.player.repeating';
  switch (type) {
    case 'tv_stream_limit_reached':
    case 'outranked':
      return 'live.player.limit';
    case 'tv_source_refused':
    case 'unsupported_source':
    case 'tv_unsupported_source':
      return 'live.player.unsupported';
    case 'permission_denied':
    case 'access_changed':
    case 'signed_out':
    case 'profile_changed':
      return 'live.player.denied';
    case 'tv_stream_stopped':
    case 'stopped_by_admin':
      return 'live.player.admin';
    default:
      return 'live.player.stopped';
  }
}

/**
 * One instance per player, including while it is docked. A new tune supersedes the previous
 * attempt immediately. A late start still owns a server stream, so always stop it by its own id.
 */
export class ChannelSession {
  private readonly playerId = uuidV4();
  private revision = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private active?: string;
  private opening?: string;
  private paused = false;
  private advancing = false;
  private live?: Extract<ChannelState, { kind: 'live' }>;
  private recovery?: Recovery;
  private retries = 0;
  private reloaded = false;
  private stalls = 0;
  private stalledMs = 0;
  private waitingSince?: number;

  constructor(
    private readonly client: SiloClient,
    private readonly baseUrl: string,
    private readonly show: (state: ChannelState) => void,
  ) {}

  playback(event: 'playing' | 'waiting' | 'pause' | 'seeking') {
    if (event === 'waiting') {
      if (this.advancing && this.waitingSince === undefined) {
        this.waitingSince = Date.now();
        this.stalls++;
      }
      return;
    }
    this.advancing = event === 'playing';
    if (event !== 'seeking') this.paused = event === 'pause';
    if (this.advancing) this.resetRecovery();
    this.stalledMs += this.waited();
    this.waitingSince = undefined;
  }

  private waited() {
    return this.waitingSince === undefined ? 0 : Math.max(0, Date.now() - this.waitingSince);
  }

  private stop(id?: string) {
    if (!id) return;
    void this.client
      .DELETE('/api/v2/tv/sessions/{session_id}', {
        params: { path: { session_id: id } },
      })
      .catch(() => undefined);
  }

  private cancel(replace: boolean) {
    this.revision++;
    this.live = undefined;
    this.resetRecovery();
    clearTimeout(this.timer);
    this.stop(this.opening);
    this.opening = undefined;
    if (!replace) {
      this.stop(this.active);
      this.active = undefined;
    }
  }

  dispose() {
    this.cancel(false);
  }

  fail(message: MessageKey) {
    this.dispose();
    this.show({ kind: 'error', message });
  }

  private resetRecovery() {
    clearTimeout(this.recovery?.timer);
    this.recovery = undefined;
    this.reloaded = false;
    this.retries = 0;
  }

  private master(session: LiveSession) {
    if (!session.master_url) throw new Error('No playlist');
    const master = new URL(session.master_url, this.baseUrl);
    if (master.origin !== new URL(this.baseUrl).origin) throw new Error('Invalid live source');
    return master.href;
  }

  /** Check the same session before each reload. Heartbeats keep running on their own timer. */
  mediaFailed(status: number | undefined, reload: () => void) {
    const live = this.live;
    if (!live || this.recovery) return;
    const pending: Recovery = {};
    this.recovery = pending;
    const check = async (waited: boolean) => {
      try {
        const { data, response } = await this.client.GET('/api/v2/tv/sessions/{session_id}', {
          params: { path: { session_id: live.session.id } },
        });
        if (this.recovery !== pending) return;
        if (data?.state === 'ended') {
          return this.fail(failure(data.refusal?.type ?? data.end_reason, data.refusal?.code));
        }
        if ([401, 403].includes(response.status) || status === 401 || status === 403) {
          return this.fail('live.player.denied');
        }
        // A retired epoch merits one immediate reload. A 503 always waits, even if the
        // server says ready, because it can be repackaging under the very same grant.
        const transient = status === 503 || (status === 410 && !this.reloaded);
        if (!transient || !data || data.id !== live.session.id) {
          return this.fail('live.player.failed');
        }
        if (
          (status === 503 && !waited) ||
          data.state === 'starting' ||
          data.state === 'reconnecting'
        ) {
          const delay = RETRY_DELAYS[this.retries++];
          if (!delay) return this.fail('live.player.failed');
          pending.timer = setTimeout(() => void check(true), delay);
          return;
        }
        if (data.state !== 'ready') return this.fail('live.player.failed');
        const url = this.master(data);
        if (status === 410) this.reloaded = true;
        this.playback('seeking');
        if (url === live.url) reload();
        else {
          this.live = { ...live, session: data, url };
          this.show(this.live);
        }
        this.recovery = undefined;
      } catch {
        if (this.recovery === pending) this.fail('live.player.failed');
      }
    };
    void check(false);
  }

  tune(
    id: string,
    capabilities: S['TVCapabilities'] | undefined,
    limit: number | null,
    recover = true,
  ) {
    this.cancel(true);
    this.show({ kind: 'loading' });
    const revision = this.revision;
    const current = () => this.revision === revision;
    const run = (task: () => Promise<void>) => {
      void task().catch((error) => {
        if (!current()) return;
        if (error instanceof SiloApiError && error.code === 'installation_changed') {
          forgetInstallation(this.baseUrl);
        }
        this.fail(error instanceof SiloApiError ? failure(error.code) : 'live.player.failed');
      });
    };
    const later = (ms: number, task: () => Promise<void>) => {
      this.timer = setTimeout(() => run(task), ms);
    };
    run(async () => {
      const params = { path: { channel_id: id } };
      const tune = await this.client.POST('/api/v2/tv/channels/{channel_id}/tune', { params });
      if (!current()) return;
      const slot = tune.data;
      if (!slot) throw toApiError(tune.error, tune.response);
      const retune = () => this.tune(id, capabilities, limit);
      if (slot.status !== 'session_required') {
        this.stop(this.active);
        this.active = undefined;
        if (slot.status === 'unavailable') {
          this.show({ kind: 'error', message: 'live.player.unavailable' });
          this.timer = setTimeout(retune, Math.max(1, slot.retry_after_seconds ?? 300) * 1000);
          return;
        }
        const start = slot.start_position_seconds;
        const duration = Date.parse(slot.slot_end_at ?? '') - Date.parse(slot.server_time);
        if (!slot.file_id || !slot.media_item_id || start === undefined || !(duration > 0)) {
          this.fail('live.player.failed');
          return;
        }
        const received = Date.now();
        this.timer = setTimeout(retune, duration);
        this.show({
          kind: 'scheduled',
          revision,
          item: slot.media_item_id,
          program: slot.program,
          slot: {
            fileId: slot.file_id,
            position: () => start + Math.max(0, Date.now() - received) / 1000,
          },
        });
        return;
      }
      const refreshAt = nextListing(slot.server_time, slot.program);
      const [installation, probe] = await Promise.all([
        loadInstallation(this.client, this.baseUrl),
        collectProfileProbe(),
      ]);
      if (!current()) return;
      const started = await this.client.POST('/api/v2/tv/channels/{channel_id}/session', {
        params,
        body: {
          installation_id: installation.id,
          player_instance_id: this.playerId,
          attempt_id: uuidV4(),
          replace_session_id: this.active,
          client_capabilities: liveCapabilities(probe, capabilities?.live_hevc === true, limit),
        },
      });
      if (!current()) {
        this.stop(started.data?.id);
        return;
      }
      if (!started.data) {
        const problem = toApiError(started.error, started.response);
        if (problem.code === 'installation_changed') throw problem;
        this.fail(failure(problem.code, started.error?.errors?.[0]?.code));
        return;
      }
      const sessionId = started.data.id;
      this.opening = sessionId;
      const sessionParams = { path: { session_id: sessionId } };
      const read = async () => {
        const result = await this.client.GET('/api/v2/tv/sessions/{session_id}', {
          params: sessionParams,
        });
        if (!result.data) throw toApiError(result.error, result.response);
        if (current()) update(result.data);
      };
      const heartbeat = async () => {
        const previous = this.live;
        const result = await this.client.POST('/api/v2/tv/sessions/{session_id}/heartbeat', {
          params: sessionParams,
          body: {
            is_paused: this.paused,
            ...(capabilities?.live_stall_reports
              ? {
                  stall_count: Math.min(100_000, this.stalls),
                  stalled_ms: Math.min(86_400_000, this.stalledMs + this.waited()),
                }
              : {}),
          },
        });
        if (!current()) return;
        if (result.response.status === 410) return read();
        if (!result.data) throw toApiError(result.error, result.response);
        update(result.data, previous);
      };
      const update = (session: LiveSession, previous = this.live) => {
        if (session.state === 'ended') {
          const reason = session.end_reason;
          if (
            recover &&
            !this.recovery &&
            !session.refusal &&
            reason &&
            ['ingest_ended', 'upstream_lost', 'expired', 'server_stopping'].includes(reason)
          ) {
            this.dispose();
            this.tune(id, capabilities, limit, false);
          } else {
            this.fail(failure(session.refusal?.type ?? reason, session.refusal?.code));
          }
          return;
        }
        if (this.opening && (session.state === 'starting' || session.state === 'reconnecting')) {
          later(1000, read);
          return;
        }
        if (this.opening) {
          this.stop(this.active);
          this.active = this.opening;
          this.opening = undefined;
          this.paused = false;
          this.advancing = false;
          this.stalls = this.stalledMs = 0;
          this.waitingSince = undefined;
        }
        // A heartbeat must neither race a recovery read nor restore the old master after it.
        if (!this.recovery && previous === this.live && session.state === 'ready') {
          this.live = {
            kind: 'live',
            session,
            url: this.master(session),
            program: slot.program,
            refreshAt,
          };
          this.show(this.live);
        }
        later(Math.max(1, session.heartbeat_interval_seconds) * 1000, heartbeat);
      };
      update(started.data);
    });
  }
}
