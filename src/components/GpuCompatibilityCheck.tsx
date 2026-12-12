import { useEffect, useRef, useState } from 'react';
import { open } from '@tauri-apps/api/shell';
import { invoke } from '@tauri-apps/api/tauri';
import { useLanguage } from '../contexts/LanguageContext';
import { useSettings } from '../contexts/SettingsContext';
import { ffmpegFinder } from '../services/FFmpegFinder';
import { isMacOS, isWindows } from '../utils/platform';
import '../styles/GpuCompatibilityCheck.css';

const NVIDIA_DRIVERS_URL = 'https://www.nvidia.com/en-us/drivers/';
const NVENC_API_MISMATCH = /^Driver does not support the required nvenc API version\.\s+Required:\s*(\d+\.\d+)\s+Found:\s*(\d+\.\d+)$/im;

interface GpuCompatibilityCheckProps {
  onContinue: () => void;
  onConfigure?: () => void;
  onFfmpegChanged?: () => void;
}

interface FfmpegCandidate {
  ffmpeg_path: string;
  ffprobe_path: string;
}

type SearchResult =
  | { status: 'searching' | 'canceling' | 'notFound' | 'error' }
  | { status: 'found'; candidate: FfmpegCandidate };

export function GpuCompatibilityCheck({ onContinue, onConfigure, onFfmpegChanged }: GpuCompatibilityCheckProps) {
  const { t } = useLanguage();
  const { gpuCompatibility, refreshGpuAvailability } = useSettings();
  const [driverLinkError, setDriverLinkError] = useState(false);
  const [searchResult, setSearchResult] = useState<SearchResult | null>(null);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState(false);
  const searchIdRef = useRef<string | null>(null);
  const canceledRef = useRef(false);
  const diagnostic = gpuCompatibility?.diagnostic;
  const useCpu = Boolean(gpuCompatibility?.ffmpegReady && !gpuCompatibility.available);
  const needsDriverUpdate = isWindows() && useCpu && NVENC_API_MISMATCH.test(diagnostic ?? '');
  const driverVersion = diagnostic?.match(/minimum required Nvidia driver for nvenc is (\d+(?:\.\d+)+)/i)?.[1];
  const searching = searchResult?.status === 'searching' || searchResult?.status === 'canceling';

  useEffect(() => () => {
    const searchId = searchIdRef.current;
    searchIdRef.current = null;
    if (searchId) {
      void invoke('cancel_compatible_ffmpeg_search', { searchId }).catch(console.warn);
    }
  }, []);

  const handleRecheck = async () => {
    if (searchIdRef.current) return;
    const searchId = crypto.randomUUID();
    searchIdRef.current = searchId;
    canceledRef.current = false;
    setSearchResult(null);
    setApplyError(false);

    try {
      const current = await refreshGpuAvailability();
      if (current.available || !isWindows() || searchIdRef.current !== searchId) return;
      setSearchResult({ status: 'searching' });
      const candidate = await invoke<FfmpegCandidate | null>('find_compatible_ffmpeg', { searchId });
      if (searchIdRef.current !== searchId) return;
      setSearchResult(canceledRef.current ? null : candidate ? { status: 'found', candidate } : { status: 'notFound' });
    } catch (error) {
      console.warn('FFmpeg search failed:', error);
      if (searchIdRef.current === searchId) setSearchResult({ status: 'error' });
    } finally {
      if (searchIdRef.current === searchId) searchIdRef.current = null;
    }
  };

  const handleCancel = async () => {
    const searchId = searchIdRef.current;
    if (!searchId) return;
    canceledRef.current = true;
    setSearchResult({ status: 'canceling' });
    try {
      await invoke('cancel_compatible_ffmpeg_search', { searchId });
    } catch (error) {
      console.warn('Failed to cancel FFmpeg search:', error);
      if (searchIdRef.current === searchId) setSearchResult({ status: 'searching' });
    }
  };

  const handleUseCandidate = async (candidate: FfmpegCandidate) => {
    setApplying(true);
    setApplyError(false);
    try {
      await invoke('use_compatible_ffmpeg', {
        ffmpegPath: candidate.ffmpeg_path,
        ffprobePath: candidate.ffprobe_path,
      });
      ffmpegFinder.clearCache();
      await refreshGpuAvailability();
      setSearchResult(null);
      onFfmpegChanged?.();
    } catch (error) {
      console.warn('Failed to use compatible FFmpeg:', error);
      setApplyError(true);
    } finally {
      setApplying(false);
    }
  };

  let message = t('update.checking');
  if (gpuCompatibility?.available) {
    message = t('gpuHelp.available');
  } else if (useCpu) {
    message = t('gpuHelp.cpuExplanation');
  } else if (gpuCompatibility) {
    message = t('gpuHelp.ffmpegRequired');
  }

  return (
    <div className="gpu-check">
      <div role="status">
        <p>{message}</p>
        {needsDriverUpdate && (
          <p>{driverVersion
            ? t('gpuHelp.driverSteps').replace('{version}', driverVersion)
            : t('gpuHelp.driverStepsWithoutVersion')}</p>
        )}
        {searching && <p>{t('gpuHelp.searching')}</p>}
        {searchResult?.status === 'notFound' && <p>{t('gpuHelp.notFound')}</p>}
        {searchResult?.status === 'error' && <p>{t('gpuHelp.searchError')}</p>}
      </div>
      {searchResult?.status === 'found' && (
        <div className="gpu-check-candidate" role="status">
          <strong>{t('gpuHelp.found')}</strong>
          <div className="gpu-check-diagnostic">{searchResult.candidate.ffmpeg_path}</div>
          {!searchResult.candidate.ffprobe_path && <p>{t('gpuHelp.ffprobeRequired')}</p>}
          {applyError && <p>{t('gpuHelp.applyError')}</p>}
        </div>
      )}
      <div className="gpu-check-actions">
        {searchResult?.status === 'found' && Boolean(searchResult.candidate.ffprobe_path) && (
          <button type="button" className="gpu-check-continue" disabled={applying} onClick={() => void handleUseCandidate(searchResult.candidate)}>
            {t('gpuHelp.useCompatibleFfmpeg')}
          </button>
        )}
        {useCpu && (
          <button type="button" className={searchResult?.status === 'found' ? undefined : 'gpu-check-continue'} disabled={applying} onClick={onContinue}>
            {t('gpuHelp.continueOnCpu')}
          </button>
        )}
        {needsDriverUpdate && (
          <a href={NVIDIA_DRIVERS_URL} onClick={(event) => {
            event.preventDefault();
            setDriverLinkError(false);
            void open(NVIDIA_DRIVERS_URL).catch(() => setDriverLinkError(true));
          }}>{t('gpuHelp.drivers')}</a>
        )}
        {gpuCompatibility?.ffmpegReady === false && onConfigure && (
          <button type="button" onClick={onConfigure}>{t('ffmpeg.toggleConfigure')}</button>
        )}
        {searching ? (
          <button type="button" disabled={searchResult?.status === 'canceling'} onClick={() => void handleCancel()}>
            {t('gpuHelp.cancelSearch')}
          </button>
        ) : (
          <button type="button" disabled={!gpuCompatibility || applying} onClick={() => void handleRecheck()}>
            {gpuCompatibility?.ffmpegReady ? t('gpuHelp.recheck') : t(isMacOS() ? 'gpu.checkCompatibilityMac' : 'gpu.checkCompatibility')}
          </button>
        )}
      </div>
      {driverLinkError && <p role="status">{t('gpuHelp.driverLinkError').replace('{url}', NVIDIA_DRIVERS_URL)}</p>}
      {diagnostic && (
        <details>
          <summary>{t('gpuHelp.details')}</summary>
          <div className="gpu-check-diagnostic">{diagnostic.replace(
            NVENC_API_MISMATCH,
            (_, required, found) => t('ffmpeg.nvencApiMismatch').replace('{required}', required).replace('{found}', found)
          )}</div>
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
