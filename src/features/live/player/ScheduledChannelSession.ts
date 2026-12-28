import {
  PlaybackProtocol,
  type ControllerDeps,
  type ProtocolSource,
} from '../../../playback/session/PlaybackController';
import { SessionError, type Plan } from '../../../playback/session/types';

/** A re-tune creates a fresh protocol instance. It never resumes or updates a library title. */
export interface ScheduledSlot {
  fileId: string;
  position(): number;
}

class ScheduledTimeline implements ProtocolSource {
  readonly origin = 'tv' as const;
  private shift = 0;
  constructor(private readonly slot: ScheduledSlot) {}

  get fileId() {
    return this.slot.fileId;
  }

  acceptFile(fileId: string) {
    // The library lookup may return a different edition if the scheduled file disappeared.
    if (fileId !== this.fileId) throw new SessionError('noFile');
  }

  position() {
    return this.slot.position();
  }

  adoptPlan(plan: Plan, previousFile: string, requestedPosition: number) {
    if (plan.effective_media_file_id === previousFile) return requestedPosition;
    // Alternate versions are aligned to the same program end, not the same starting position.
    const position = plan.timeline.source_start_seconds;
    this.shift += position - requestedPosition;
    return position;
  }

  seek(position: number | 'live') {
    const edge = Math.max(0, this.position() + this.shift);
    return position === 'live' ? edge : Math.min(position, edge);
  }
}

export class ScheduledChannelSession extends PlaybackProtocol {
  constructor(deps: ControllerDeps, slot: ScheduledSlot) {
    super(deps, new ScheduledTimeline(slot));
  }
}
