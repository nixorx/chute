import { useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { toApiError } from '../../../api/client';
import type { components } from '../../../api/generated/schema';
import { useSilo } from '../../../app/SiloContext';
import { rowImageQuery } from '../../../ui/media';
import type { TVHomeRow } from '../capabilities';

export type OnNowItem = components['schemas']['TVOnNowItem'];

export interface LiveRow {
  id: string;
  shape: 'landscape';
  row: TVHomeRow;
  items: OnNowItem[];
  serverTime: string;
  hasMore: boolean;
}

function visibleRows(results: UseQueryResult<LiveRow>[]) {
  return results.flatMap(({ data, isError }) => (!isError && data?.items.length ? [data] : []));
}

/** TV rows are independent of the library. A slow or empty group never holds up its neighbors. */
export function useLiveRows(enabled: boolean) {
  const { client, baseUrl, session } = useSilo();
  const key = ['tv', 'home', baseUrl, session.get()?.profileId];
  const rows = useQuery({
    queryKey: key,
    enabled,
    retry: false,
    refetchInterval: 60_000,
    queryFn: async ({ signal }) => {
      const { data, error, response } = await client.GET('/api/v2/tv/home-rows', { signal });
      if (!data) throw toApiError(error, response);
      return data.items.filter((row) => row.available && !row.hidden);
    },
  });
  const shown = enabled && !rows.isError ? (rows.data ?? []) : [];
  return useQueries({
    queries: shown.map((row) => ({
      queryKey: [...key, row],
      retry: false,
      refetchInterval: 30_000,
      queryFn: async ({ signal }: { signal: AbortSignal }): Promise<LiveRow> => {
        const filter =
          row.source === 'favorites'
            ? { favorites_only: true }
            : row.source === 'collection'
              ? { collection_id: row.collection_id }
              : { group: row.group };
        const { data, error, response } = await client.GET('/api/v2/tv/on-now', {
          signal,
          params: { query: { ...filter, limit: row.item_limit, ...rowImageQuery() } },
        });
        if (!data) throw toApiError(error, response);
        return {
          id: `tv:${row.id}`,
          shape: 'landscape',
          row,
          items: data.items.slice(0, row.item_limit),
          serverTime: data.server_time,
          hasMore: !!data.page?.has_more || data.items.length > row.item_limit,
        };
      },
    })),
    combine: visibleRows,
  });
}

/** Missing anchors (including a section drawn only as the hero) put their rows at the top. */
export function withLiveRows<T extends { id: string }>(
  sections: T[],
  live: LiveRow[],
): (T | LiveRow)[] {
  if (!live.length) return sections;
  const ids = new Set(sections.map(({ id }) => id));
  const rows: (T | LiveRow)[] = live.filter(({ row }) => row.after === null || !ids.has(row.after));
  for (const section of sections) {
    rows.push(section, ...live.filter(({ row }) => row.after === section.id));
  }
  return rows;
}
