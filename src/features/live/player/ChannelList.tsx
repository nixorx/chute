import { useCallback, useEffect, useRef, useState } from 'react';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import { toApiError } from '../../../api/client';
import { useSilo, type SiloContextValue } from '../../../app/SiloContext';
import { FocusGroup, moveFocusTo, useBackHandler, useReturnFocus } from '../../../app/nav';
import { Button } from '../../../app/ui';
import { useT } from '../../../i18n';
import type { S } from '../../../playback/session/types';

type Channel = S['TVChannel'];
type Page = { around: string } | { cursor: string } | { offset: number };
const PAGE_SIZE = 8;

function channelPage({ client, session, baseUrl }: SiloContextValue, page: Page) {
  return queryOptions({
    queryKey: ['tv', baseUrl, session.get()?.profileId, 'player', page],
    queryFn: async ({ signal }) => {
      const result = await client.GET('/api/v2/tv/channels', {
        params: { query: { limit: PAGE_SIZE, ...page } },
        signal,
      });
      if (!result.data) throw toApiError(result.error, result.response);
      return result.data;
    },
    retry: false,
    staleTime: 15_000,
  });
}

/** The current channel generally sits in the middle. At an edge, follow the cursor or wrap. */
export function useChannelStep(channel: Channel, select: (channel: Channel) => void) {
  const cache = useQueryClient();
  const silo = useSilo();
  const sequence = useRef(0);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [channel.id],
  );
  return useCallback(
    async (step: 1 | -1) => {
      const request = ++sequence.current;
      const read = (page: Page) => cache.fetchQuery(channelPage(silo, page));
      const page = await read(channel.listed ? { around: channel.id } : { offset: 0 });
      if (request !== sequence.current) return;
      const at = page.items.findIndex((item) => item.id === channel.id);
      let picked = at < 0 ? page.items[0] : page.items[at + step];
      if (!picked) {
        const cursor = step === 1 ? page.page?.next_cursor : page.position?.previous_cursor;
        const offset =
          step === 1 ? 0 : Math.max(0, (page.position?.total ?? page.items.length) - PAGE_SIZE);
        const next = await read(cursor ? { cursor } : { offset });
        picked = next.items[step === 1 ? 0 : next.items.length - 1];
      }
      if (request === sequence.current && picked && picked.id !== channel.id) select(picked);
    },
    [cache, channel, select, silo],
  );
}

export interface Choice {
  title: string;
  checked: boolean;
  pick: () => void;
}

interface Options {
  title: string;
  choices: Choice[];
  close: () => void;
  previous?: () => void;
  next?: () => void;
}

function OptionsPage({ title, choices, close, previous, next }: Options) {
  const t = useT();
  const selected = Math.max(
    0,
    choices.findIndex((item) => item.checked),
  );
  const rows = [
    ...(previous
      ? [{ title: t('live.player.previousPage'), checked: false, pick: previous, icon: ChevronUp }]
      : []),
    ...choices.map((choice) => ({ ...choice, icon: choice.checked ? Check : undefined })),
    ...(next
      ? [{ title: t('live.player.nextPage'), checked: false, pick: next, icon: ChevronDown }]
      : []),
  ];
  const key = (index: number) => 'live-option-' + index;
  const [firstFocus] = useState(() => key(selected + Number(!!previous)));
  useEffect(() => {
    moveFocusTo(firstFocus);
  }, [firstFocus]);
  return (
    <FocusGroup
      focusKey="live-options"
      boundary
      autoRestoreFocus={false}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="live-channel-list"
      onArrow={(direction, from) => {
        if (direction === 'left' || direction === 'right') {
          close();
          return true;
        }
        const index = rows.findIndex((_, i) => key(i) === from);
        return moveFocusTo(key(index + (direction === 'down' ? 1 : -1)));
      }}
    >
      <h2>{title}</h2>
      {rows.map(({ title, pick, checked, icon: Icon }, i) => (
        <Button key={i} focusKey={key(i)} aria-pressed={checked} onClick={pick}>
          <span>{title}</span>
          {Icon && <Icon aria-hidden size={32} />}
        </Button>
      ))}
    </FocusGroup>
  );
}

export function TrackList({ title, choices, close }: Options) {
  useReturnFocus('live-toggle');
  useBackHandler(close);
  const [start, setStart] = useState(
    () =>
      Math.floor(
        Math.max(
          0,
          choices.findIndex((item) => item.checked),
        ) / PAGE_SIZE,
      ) * PAGE_SIZE,
  );
  return (
    <OptionsPage
      key={start}
      title={title}
      choices={choices.slice(start, start + PAGE_SIZE)}
      close={close}
      previous={start > 0 ? () => setStart(start - PAGE_SIZE) : undefined}
      next={start + PAGE_SIZE < choices.length ? () => setStart(start + PAGE_SIZE) : undefined}
    />
  );
}

export function ChannelList({
  channel,
  select,
  close,
}: {
  channel: Channel;
  select: (channel: Channel) => void;
  close: () => void;
}) {
  const t = useT();
  const silo = useSilo();
  const first = channel.listed ? { around: channel.id } : { offset: 0 };
  const [page, setPage] = useState<Page>(first);
  const query = useQuery(channelPage(silo, page));
  const before = query.data?.position?.previous_cursor;
  const after = query.data?.page?.next_cursor;
  useReturnFocus('live-toggle');
  useBackHandler(close);
  useEffect(() => {
    if (query.isPending) moveFocusTo('live-cancel');
  }, [query.isPending]);
  if (query.isPending) {
    return (
      <FocusGroup
        boundary
        focusKey="live-options"
        role="dialog"
        aria-modal="true"
        className="live-channel-list"
      >
        <Button focusKey="live-cancel" onClick={close}>
          {t('live.player.channels')}
        </Button>
        {Array.from({ length: PAGE_SIZE }, (_, i) => (
          <div className="row skeleton" key={i} />
        ))}
      </FocusGroup>
    );
  }
  const choices = query.data?.items.map((item) => ({
    title: [item.number, item.name].filter(Boolean).join('  '),
    checked: item.id === channel.id,
    pick: () => {
      close();
      select(item);
    },
  }));
  return (
    <OptionsPage
      key={JSON.stringify(page)}
      title={t('live.player.channels')}
      close={close}
      choices={
        choices?.length
          ? choices
          : [
              {
                title: t('common.retry'),
                checked: false,
                pick: () => {
                  if ('cursor' in page) setPage(first);
                  else void query.refetch();
                },
              },
            ]
      }
      previous={before ? () => setPage({ cursor: before }) : undefined}
      next={after ? () => setPage({ cursor: after }) : undefined}
    />
  );
}
