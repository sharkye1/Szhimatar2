import { useState } from 'react';
import { open } from '@tauri-apps/api/shell';
import { useLanguage } from '../contexts/LanguageContext';
import { useSettings } from '../contexts/SettingsContext';
import { isWindows } from '../utils/platform';
import '../styles/GpuCompatibilityCheck.css';

const NVIDIA_DRIVERS_URL = 'https://www.nvidia.com/en-us/drivers/';
const NVENC_API_MISMATCH = /^Driver does not support the required nvenc API version\.\s+Required:\s*(\d+\.\d+)\s+Found:\s*(\d+\.\d+)$/im;

export function GpuCompatibilityCheck() {
  const { t } = useLanguage();
  const { gpuCompatibility } = useSettings();
  const [driverLinkError, setDriverLinkError] = useState(false);
  const diagnostic = gpuCompatibility?.diagnostic;
  const mismatch = isWindows() && diagnostic?.match(NVENC_API_MISMATCH);
  const driverVersion = diagnostic?.match(/minimum required Nvidia driver for nvenc is (\d+(?:\.\d+)+)/i)?.[1];
  const message = gpuCompatibility?.available ? t('gpuHelp.available')
    : gpuCompatibility?.ffmpegReady ? t('gpuHelp.cpuExplanation') : t('gpuHelp.ffmpegRequired');

  return (
    <div className="gpu-check">
      <div role="status">
        <p>{message}</p>
        {mismatch && (
          <p>
            {t('ffmpeg.nvencApiMismatch').replace('{required}', mismatch[1]).replace('{found}', mismatch[2])}
            {' '}{driverVersion
              ? t('gpuHelp.driverSteps').replace('{version}', driverVersion)
              : t('gpuHelp.driverStepsWithoutVersion')}
            {' '}<a href={NVIDIA_DRIVERS_URL} onClick={(event) => {
              event.preventDefault();
              setDriverLinkError(false);
              void open(NVIDIA_DRIVERS_URL).catch(() => setDriverLinkError(true));
            }}>{t('gpuHelp.drivers')}</a>
          </p>
        )}
      </div>
      {driverLinkError && <p role="status">{t('gpuHelp.driverLinkError').replace('{url}', NVIDIA_DRIVERS_URL)}</p>}
      {diagnostic && (
        <details>
          <summary>{t('gpuHelp.details')}</summary>
          <div className="gpu-check-diagnostic">{diagnostic}</div>
        </details>
      )}
    </div>
  );
}

export function GpuFallbackNotice({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { t, isEmp } = useLanguage();
  const { gpuCompatibility } = useSettings();
  if (isEmp || gpuCompatibility?.available !== false ||
      !NVENC_API_MISMATCH.test(gpuCompatibility.diagnostic ?? '')) return null;

  return (
    <div className="gpu-fallback-notice">
      <span>{t('gpuHelp.cpuNotice')}</span>
      <button type="button" onClick={onOpenSettings}>{t('gpuHelp.openSettings')}</button>
    </div>
  );
}
