import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/tauri';
import { open } from '@tauri-apps/api/dialog';
import { useLanguage } from '../contexts/LanguageContext';
import { useSettings } from '../contexts/SettingsContext';
import useRenderQueue from '../hooks/useRenderQueue';
import { useTauriEvent } from '../hooks/useTauriEvent';
import { installedBuilds, siblingProbe, type SetupRequest } from '../services/FFmpegFinder';
import { isWindows } from '../utils/platform';
import { GpuCompatibilityCheck } from './GpuCompatibilityCheck';
import RenderModeSelector from './RenderModeSelector';
import '../styles/FfmpegManager.css';

interface SearchProgress {
  searchId: string;
  entriesChecked: number;
  buildsChecked: number;
}

function ManualPaths({ onSave }: { onSave: (request: SetupRequest) => void }) {
  const { t } = useLanguage();
  const { ffmpegStatus: status, setupBusy } = useSettings();
  const [ffmpeg, setFfmpeg] = useState(status?.ffmpeg_path ?? '');
  const [probe, setProbe] = useState<string | null>(null);
  const changed = ffmpeg !== (status?.ffmpeg_path ?? '');
  const ffprobe = probe ?? (changed ? siblingProbe(ffmpeg) : status?.ffprobe_path ?? '');

  const browse = async (name: 'FFmpeg' | 'FFprobe') => {
    const path = await open({ multiple: false, filters: [{ name, extensions: isWindows() ? ['exe'] : ['*'] }] });
    if (typeof path === 'string') {
      if (name === 'FFmpeg') setFfmpeg(path);
      else setProbe(path);
    }
  };

  return (
    <details className="manual-section">
      <summary>{t('ffmpeg.manualSetup')}</summary>
      <p className="help-text">{t('ffmpeg.manualSetupHelp')}</p>
      {(['FFmpeg', 'FFprobe'] as const).map(name => {
        const encoder = name === 'FFmpeg';
        const id = encoder ? 'ffmpegPath' : 'ffprobePath';
        return (
          <div className="path-input-group" key={id}>
            <label htmlFor={id}>{t('ffmpeg.' + id)}</label>
            <div className="path-input">
              <input id={id} type="text" disabled={setupBusy}
                value={encoder ? ffmpeg : ffprobe}
                onChange={event => (encoder ? setFfmpeg : setProbe)(event.target.value)}
                placeholder={t('ffmpeg.' + id + 'Placeholder')} />
              <button type="button" onClick={() => void browse(name)} disabled={setupBusy} className="btn-browse"
                aria-label={`${t('ffmpeg.browse')} ${name}`}>
                {t('ffmpeg.browse')}
              </button>
            </div>
          </div>
        );
      })}
      <button type="button" className="btn-primary" disabled={setupBusy || !ffmpeg.trim()}
        onClick={() => onSave({ kind: 'manual', ffmpeg, ffprobe: changed && probe === null ? undefined : ffprobe })}>
        {t('ffmpeg.savePaths')}
      </button>
    </details>
  );
}

export function FfmpegManager({ onContinue }: { onContinue: () => void }) {
  const { t, language } = useLanguage();
  const { ffmpegStatus: status, setupFfmpeg, setupBusy, updateSettings } = useSettings();
  const { gpuAvailable, renderMode, setRenderMode } = useRenderQueue();
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const [revision, setRevision] = useState(0);
  const [deep, setDeep] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [progress, setProgress] = useState({ entriesChecked: 0, buildsChecked: 0 });
  const [confirmDeep, setConfirmDeep] = useState(false);
  const searchId = useRef<string | null>(null);
  const complete = status?.ffmpeg_found && status.ffprobe_found;
  const windows = isWindows();
  const builds = windows && status ? installedBuilds(status) : [];
  const size = (bytes?: number | null) => bytes == null ? t('gpuHelp.sizeUnknown')
    : (bytes / 1048576).toLocaleString(language === 'ru' ? 'ru' : 'en', { maximumFractionDigits: 1 }) + ' ' + t('gpuHelp.mb');
  const versionLabel = (line: string) => line.trim().split(/\s+/)[2] || line;

  useTauriEvent<SearchProgress>('ffmpeg-deep-search-progress', event => {
    if (event.payload.searchId !== searchId.current) return;
    setProgress(previous => ({
      entriesChecked: Math.max(previous.entriesChecked, event.payload.entriesChecked),
      buildsChecked: Math.max(previous.buildsChecked, event.payload.buildsChecked),
    }));
  });

  const cancel = async (silent = false) => {
    const id = searchId.current;
    if (!id) return;
    if (!silent) setCanceling(true);
    try {
      await invoke('cancel_compatible_ffmpeg_search', { searchId: id });
      if (searchId.current === id) searchId.current = null;
    } catch (err) {
      if (!silent) {
        setError(String(err));
        setCanceling(false);
      }
    }
  };
  useEffect(() => () => { void cancel(true); }, []);

  const run = async (request: SetupRequest) => {
    setError('');
    setResult('');
    setConfirmDeep(false);
    if (request.kind === 'deep') {
      searchId.current = request.searchId;
      setProgress({ entriesChecked: 0, buildsChecked: 0 });
      setCanceling(false);
      setDeep(true);
    }
    try {
      const gpu = await setupFfmpeg(request);
      if (request.kind === 'deep' && !searchId.current) return;
      setRevision(value => value + 1);
      if (request.kind !== 'manual' && windows && !gpu.available && gpu.ffmpegReady) {
        setResult(request.kind === 'deep' ? 'gpuHelp.notFound' : 'gpuHelp.noFastMatch');
      } else if (gpu.ffmpegReady) {
        setResult(request.kind === 'manual' ? 'gpuHelp.saved' : 'ffmpeg.searchComplete');
      } else {
        setResult('ffmpeg.ffmpegNotFound');
      }
    } catch (err) {
      setError(String(err));
    } finally {
      searchId.current = null;
      setDeep(false);
      setCanceling(false);
    }
  };

  const selectMode = (mode: 'cpu' | 'gpu' | 'duo') => {
    setRenderMode(mode);
    updateSettings({ renderMode: mode }, true);
  };

  return (
    <div className="ffmpeg-manager" aria-busy={setupBusy}>
      <div className="ffmpeg-heading">
        <h2>{t('ffmpeg.setup')}{windows && ' + NVENC'}</h2>
        {status?.ffmpeg_found && <span>{t(status.manual ? 'gpuHelp.manual' : 'gpuHelp.automatic')}</span>}
      </div>
      <div className="ffmpeg-status">
        {(['ffmpeg', 'ffprobe'] as const).map(tool => {
          const found = status?.[`${tool}_found`];
          const version = status?.[`${tool}_version`];
          const path = status?.[`${tool}_path`];
          return (
            <div key={tool} className="status-item">
              <strong>{tool === 'ffmpeg' ? 'FFmpeg' : 'FFprobe'}</strong>
              <span className={found ? 'status-found' : 'status-missing'} title={version}>
                {found && status ? <>
                  ✓ {t('gpuHelp.version')} {versionLabel(version || '')}
                  <span className="binary-size"> · {size(tool === 'ffmpeg' ? status.ffmpeg_bytes : status.ffprobe_bytes)}</span>
                </> : t('ffmpeg.notFound')}
              </span>
              {found && <div className="status-path" title={path}>{path}</div>}
            </div>
          );
        })}
      </div>
      {setupBusy ? (
        <div className="deep-search-progress">
          <p role="status">{t(canceling ? 'gpuHelp.cancelingSearch' : deep ? 'gpuHelp.searching' : 'ffmpeg.searching')}</p>
          {deep && <div className="deep-search-bar">
            <progress aria-label={t('gpuHelp.searchProgress')} />
            <div className="deep-search-track" aria-hidden="true" />
          </div>}
          {deep && windows && <>
            <div className="deep-search-counts">
              <span>{t('gpuHelp.entriesChecked').replace('{count}', progress.entriesChecked.toLocaleString())}</span>
              <span>{t('gpuHelp.buildsChecked').replace('{count}', progress.buildsChecked.toLocaleString())}</span>
            </div>
          </>}
        </div>
      ) : (
        <>
          <GpuCompatibilityCheck />
          {status?.ffmpeg_found && (
            <RenderModeSelector mode={renderMode} onModeChange={selectMode} gpuAvailable={gpuAvailable} />
          )}
        </>
      )}
      <div className="gpu-check-actions">
        <button type="button" className="gpu-check-continue" disabled={setupBusy} onClick={() => void run({ kind: 'auto' })}>
          {t(complete ? 'gpuHelp.recheck' : 'ffmpeg.autoSearch')}
        </button>
        {!setupBusy && (!complete || windows) && !confirmDeep && (
          <button type="button" onClick={() => setConfirmDeep(true)}>{t('ffmpeg.startDeepSearch')}</button>
        )}
        {deep && windows && <button type="button" disabled={canceling} onClick={() => void cancel()}>{t('gpuHelp.cancelSearch')}</button>}
        {!setupBusy && complete && !gpuAvailable && (
          <button type="button" onClick={() => { selectMode('cpu'); onContinue(); }}>{t('gpuHelp.continueOnCpu')}</button>
        )}
      </div>
      {complete && <p className="ffmpeg-search-hint">{t('gpuHelp.searchHint')}</p>}
      {confirmDeep && (
        <div className="deep-confirm">
          <p>{t('ffmpeg.deepSearchWarning')}</p>
          <div className="gpu-check-actions">
            <button type="button" onClick={() => void run({ kind: 'deep', searchId: crypto.randomUUID() })}>
              {t('ffmpeg.startDeepSearch')}
            </button>
            <button type="button" onClick={() => setConfirmDeep(false)}>{t('ffmpeg.cancel')}</button>
          </div>
        </div>
      )}
      {result && <p role="status">{t(result)}</p>}
      {error && <div className="error-message" role="alert">{error}</div>}
      {builds.length > 0 && (
        <details className="build-list" open={builds.length > 1}>
          <summary>{t('gpuHelp.builds')} ({builds.length})</summary>
          {builds.map((build, index) => {
            const available = build.gpu?.ffmpegReady ? build.gpu.available : undefined;
            return (
              <div className="build-row" key={build.ffmpeg_path}>
                <div className="build-info">
                  <strong title={build.ffmpeg_version}>{versionLabel(build.ffmpeg_version)}</strong>
                  <span className="binary-size">{size(build.ffmpeg_bytes)}</span>
                  <div className="build-path">{build.ffmpeg_path}</div>
                  {!build.ffprobe_found && <small>{t('gpuHelp.missingProbe')}</small>}
                </div>
                <span className={available ? 'status-found' : 'build-note'} title={build.gpu?.diagnostic ?? undefined}>
                  {available === undefined ? t('gpuHelp.unknown') : available
                    ? '✓ ' + t('gpuHelp.supported') : '− ' + t('gpuHelp.unsupported')}
                </span>
                {index === 0 ? <strong className="build-active">{t('gpuHelp.active')}</strong> : (
                  <button type="button" disabled={setupBusy} onClick={() => void run({
                    kind: 'manual', ffmpeg: build.ffmpeg_path,
                    ffprobe: build.ffprobe_path || status?.ffprobe_path || undefined,
                  })}>{t('gpuHelp.use')}</button>
                )}
              </div>
            );
          })}
        </details>
      )}
      <ManualPaths key={revision} onSave={run} />
      <div className="help-section">
        <details>
          <summary>{t('ffmpeg.whereToGet')}</summary>
          <p>{t('ffmpeg.downloadFrom')} <a href="https://ffmpeg.org/download.html" target="_blank" rel="noopener noreferrer">
            ffmpeg.org/download.html
          </a></p>
          {windows && <p>{t('ffmpeg.forWindows')} <a href="https://www.gyan.dev/ffmpeg/builds/" target="_blank" rel="noopener noreferrer">
            gyan.dev/ffmpeg/builds
          </a></p>}
        </details>
      </div>
    </div>
  );
}
