import { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Search,
  SlidersHorizontal,
  Square,
  Star,
} from 'lucide-react';
import type { components } from '../../../api/generated/schema';
import {
  FocusGroup,
  focusFromPointer,
  getCurrentFocusKey,
  returnFocusTo,
  moveFocusTo,
  type ArrowHandler,
} from '../../../app/nav';
import { useNotify } from '../../../app/notice';
import { useContentBack } from '../../../app/shell/ShellBack';
import { Button } from '../../../app/ui';
import { useLanguage, useT } from '../../../i18n';
import { nextScrollIndex, useActiveRow } from '../../../ui/media';
import { useProfileSetting } from '../../settings/profileSettings';
import { FilterDialog, SearchDialog, SlotDialog, type Selection } from './GuideDialogs';
import { GuideRows, GuideSkeleton, Highlights, ROWS, FAVORITE, guideKey } from './GuideRows';
import { guideClock, halfHour, listings, slotAt, type Line, type Slot } from './listings';
import { SPAN, useFavorite, useListings, type Channel } from './queries';
import './guide.css';

type TV = components['schemas'];
interface Props {
  onTune: (channel: Channel) => void;
  playing?: Channel;
  onStop: () => void;
  initialFilter?: Pick<TV['TVHomeRow'], 'source' | 'collection_id' | 'group'>;
  capabilities?: TV['TVCapabilities'];
}

type Panel = 'filters' | 'search' | { channel: Channel; slot: Slot };

function initialSelection(source: Props['initialFilter']): Selection {
  if (source?.source === 'collection') return { filter: { collection_id: source.collection_id } };
  if (source?.source === 'group') return { filter: { group: source.group }, label: source.group };
  return { filter: {} };
}

export function LiveGuide({ onTune, playing, onStop, initialFilter, capabilities }: Props) {
  const t = useT();
  const lang = useLanguage();
  const notify = useNotify();
  const [full, setFull] = useState(!initialFilter);
  const [favorites, setFavorites] = useState(initialFilter?.source === 'favorites');
  const [selection, setSelection] = useState(() => initialSelection(initialFilter));
  const [search, setSearch] = useState('');
  const [panel, setPanel] = useState<Panel>();
  const [time, setTime] = useState(Date.now);
  const [windowStart, setWindowStart] = useState(() => halfHour(Date.now()));
  const [following, setFollowing] = useState(true);
  const start = full ? windowStart : undefined;
  const query = useListings(selection.filter, favorites, search, start);
  const { rows, end } = useMemo(() => listings(query.data?.pages ?? []), [query.data]);
  const page = query.data?.pages[0];
  const timeFormat = useProfileSetting('ui.time_format').value;
  const clock = useMemo(() => page && guideClock(page, lang, timeFormat), [page, lang, timeFormat]);
  const now = page ? Date.parse(page.server_time) + Math.max(0, time - page.received) : time;
  const [active, focusRow] = useActiveRow(rows, () => 0);
  const [column, setColumn] = useState(-1);
  const [scroll, setScroll] = useState(0);
  const top = Math.min(scroll, Math.max(0, rows.length - ROWS));
  const line = rows[active];
  const col = line && line.slots[column] ? column : line ? slotAt(line, now) : 0;
  const slot = line?.slots[col];
  const hasFilter = Object.keys(selection.filter).length > 0;
  const favorite = useFavorite((channel) => {
    // An unfavorited channel leaves the filtered grid. Keep the focus on a visible neighbor
    // or on the filter itself, unless the viewer already moved elsewhere.
    if (
      !favorites ||
      !channel.favorite ||
      !line ||
      line.id !== channel.id ||
      getCurrentFocusKey() !== guideKey(line, FAVORITE)
    )
      return;
    const neighbor = rows[active + 1] ?? rows[active - 1];
    returnFocusTo(neighbor ? guideKey(neighbor, FAVORITE) : 'live-favorites');
  });

  // The server gives the time at receipt. Between refreshes only the elapsed time on the TV counts.
  useEffect(() => {
    const timer = setInterval(() => setTime(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  if (
    full &&
    following &&
    page &&
    (now < windowStart || now >= end) &&
    halfHour(now) !== windowStart
  ) {
    setWindowStart(halfHour(now));
  }

  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = query;
  useEffect(() => {
    if (hasNextPage && !isFetching && !isFetchNextPageError && top + ROWS + 3 >= rows.length) {
      void fetchNextPage();
    }
  }, [hasNextPage, isFetching, isFetchNextPageError, fetchNextPage, top, rows.length]);

  const close = () => setPanel(undefined);
  useContentBack(() => {
    if (panel) {
      close();
      return true;
    }
    return false;
  });

  function resetPosition() {
    focusRow(0);
    setColumn(-1);
    setScroll(0);
  }
  function jump(at?: number) {
    setWindowStart(at ?? halfHour(now));
    setFollowing(at === undefined);
    setColumn(-1);
  }
  function setView(showFull: boolean) {
    if (full === showFull) return;
    resetPosition();
    setFull(showFull);
    jump();
  }
  function focus(index: number, column: number) {
    focusRow(index);
    setColumn(column);
    if (!focusFromPointer()) setScroll(nextScrollIndex(top, index, ROWS, rows.length));
  }
  function tune(channel: Channel) {
    if (channel.unplayable) notify(t('live.guide.unsupported'));
    else onTune(channel);
  }
  function choose(row: Line, slot: Slot) {
    if (row.channel.unplayable) return notify(t('live.guide.unsupported'));
    if (!slot.program && !slot.block) return notify(t('live.guide.unavailable'));
    if (full && (slot.start > now || slot.end <= now)) setPanel({ channel: row.channel, slot });
    else tune(row.channel);
  }
  const tools = [
    'live-full',
    'live-now',
    'live-favorites',
    'live-filter',
    'live-search',
    ...(full ? ['live-earlier', 'live-today', 'live-later'] : []),
    ...(playing ? ['live-expand', 'live-guide-stop'] : []),
  ];
  const arrows: ArrowHandler = (direction, key) => {
    const at = tools.indexOf(key);
    if (direction === 'up') return false;
    if (direction === 'down') {
      if (line) return moveFocusTo(guideKey(line, col));
      return moveFocusTo('live-guide-retry');
    }
    const target = tools[at + (direction === 'right' ? 1 : -1)];
    return target ? moveFocusTo(target) : true;
  };

  return (
    <div className="live-guide" data-docked={!!playing}>
      <FocusGroup
        className="live-guide-tools"
        focusKey="live-tools"
        enterable
        saveLastFocusedChild
        preferredChildFocusKey={full ? 'live-full' : 'live-now'}
        onArrow={arrows}
      >
        <Button focusKey="live-full" aria-pressed={full} onClick={() => setView(true)}>
          {t('live.guide.full')}
        </Button>
        <Button focusKey="live-now" aria-pressed={!full} onClick={() => setView(false)}>
          {t('live.guide.now')}
        </Button>
        <Button
          focusKey="live-favorites"
          aria-label={t('live.guide.favorites')}
          aria-pressed={favorites}
          onClick={() => {
            setFavorites(!favorites);
            resetPosition();
          }}
        >
          <Star size={29} fill={favorites ? 'currentColor' : 'none'} aria-hidden="true" />
        </Button>
        <Button
          focusKey="live-filter"
          aria-label={t('live.guide.filters')}
          aria-pressed={hasFilter}
          onClick={() => setPanel('filters')}
        >
          <SlidersHorizontal size={26} aria-hidden="true" />
          <span className="live-guide-label">
            {(hasFilter && selection.label) || t('live.guide.filters')}
          </span>
        </Button>
        <Button
          focusKey="live-search"
          aria-label={t('live.guide.search')}
          aria-pressed={!!search}
          onClick={() => setPanel('search')}
        >
          <Search size={28} aria-hidden="true" />
          {search ? <span className="live-guide-label">{search}</span> : null}
        </Button>
        {full ? (
          <>
            <Button
              className="live-guide-earlier"
              focusKey="live-earlier"
              aria-label={t('live.guide.earlier')}
              onClick={() => jump(windowStart - SPAN)}
            >
              <ChevronLeft size={34} aria-hidden="true" />
            </Button>
            <Button focusKey="live-today" onClick={() => jump()}>
              {t('live.guide.current')}
            </Button>
            <Button
              focusKey="live-later"
              aria-label={t('live.guide.later')}
              onClick={() => jump(Number.isFinite(end) ? end : windowStart + SPAN)}
            >
              <ChevronRight size={34} aria-hidden="true" />
            </Button>
          </>
        ) : null}
        {playing ? (
          <div className="live-guide-dock">
            <Button
              focusKey="live-expand"
              aria-label={t('live.guide.expand', { channel: playing.name })}
              onClick={() => onTune(playing)}
            >
              <Maximize2 size={30} aria-hidden="true" />
            </Button>
            <Button
              focusKey="live-guide-stop"
              aria-label={t('live.guide.stop')}
              onClick={() => {
                moveFocusTo(full ? 'live-full' : 'live-now');
                onStop();
              }}
            >
              <Square size={28} fill="currentColor" aria-hidden="true" />
            </Button>
          </div>
        ) : null}
      </FocusGroup>
      <div className="live-guide-summary">
        {line && slot && clock ? <Highlights line={line} slot={slot} clock={clock} /> : null}
      </div>
      {query.isPending ? (
        <GuideSkeleton full={full} />
      ) : !line || !clock ? (
        <div className="live-guide-message">
          <p role={query.isError ? 'alert' : 'status'}>
            {query.isError ? t('live.guide.failed') : t('live.guide.empty')}
          </p>
          <Button focusKey="live-guide-retry" onClick={() => void query.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      ) : (
        <GuideRows
          rows={rows}
          top={top}
          active={active}
          start={start}
          end={end}
          now={now}
          clock={clock}
          playing={playing}
          onFocus={focus}
          onFavorite={(channel) => {
            if (!favorite.isPending) favorite.mutate(channel);
          }}
          onTune={tune}
          onSlot={choose}
          onMore={() => {
            if (hasNextPage && !isFetching) void fetchNextPage();
          }}
        />
      )}
      {isFetchNextPageError || query.isRefetchError || query.isFetchingNextPage ? (
        <div role="status" className="live-guide-status">
          {isFetchNextPageError
            ? t('live.guide.moreError')
            : query.isRefetchError
              ? t('live.guide.failed')
              : t('live.guide.loading')}
        </div>
      ) : null}
      {panel === 'filters' ? (
        <FilterDialog
          selection={selection}
          modes={capabilities?.supported_modes ?? ['scheduled', 'live']}
          onClose={close}
          onPick={(next) => {
            setSelection(next);
            resetPosition();
            close();
          }}
        />
      ) : null}
      {panel === 'search' ? (
        <SearchDialog
          value={search}
          onClose={close}
          onSearch={(value) => {
            setSearch(value);
            resetPosition();
            close();
          }}
        />
      ) : null}
      {typeof panel === 'object' && clock ? (
        <SlotDialog channel={panel.channel} slot={panel.slot} clock={clock} onClose={close} />
      ) : null}
    </div>
  );
}
