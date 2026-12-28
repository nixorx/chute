import { useMutation } from '@tanstack/react-query';
import { useT } from '../../i18n';
import {
  useProfileSettings,
  useRereadEffectiveSettings,
  useResetProfileDeviceSetting,
  useSetProfileSettingAt,
} from './profileSettings';
import { PillRow } from './settingsRows';

const KEY = 'tv.live_buffer_seconds';

/** An override on this TV only. Dropping it lets the profile or server decide again. */
export function LiveBufferRow({ serverDefault }: { serverDefault: number }) {
  const t = useT();
  const { values, sources, answered } = useProfileSettings();
  const save = useSetProfileSettingAt('profile_device');
  const reset = useResetProfileDeviceSetting();
  const reread = useRereadEffectiveSettings();
  const write = useMutation({
    mutationFn: async (value: 0 | 5 | 10 | 'inherit') => {
      if (value === 'inherit') return reset(KEY);
      await save(KEY, value);
      await reread();
    },
  });
  const seconds = (n: number) =>
    n === 0 ? t('settings.liveBuffer.auto') : t('settings.rewind.seconds', { seconds: n });
  const device = sources[KEY] === 'profile_device';
  const inherited = sources[KEY] === 'profile' ? values[KEY] : serverDefault;
  return (
    <PillRow<0 | 5 | 10 | 'inherit'>
      id="settings-live-buffer"
      title={t('settings.liveBuffer.title')}
      hint={t('settings.liveBuffer.hint')}
      scope="device"
      choices={[
        {
          value: 'inherit',
          label: device
            ? t('settings.liveBuffer.reset')
            : t('settings.liveBuffer.inherit', { value: seconds(inherited) }),
        },
        { value: 0, label: seconds(0) },
        { value: 5, label: seconds(5) },
        { value: 10, label: seconds(10) },
      ]}
      selected={!answered ? null : device ? values[KEY] : 'inherit'}
      onPick={(value) => {
        if (!write.isPending && answered && (device || value !== 'inherit')) write.mutate(value);
      }}
      busy={write.isPending || !answered}
      failed={write.isError}
    />
  );
}
