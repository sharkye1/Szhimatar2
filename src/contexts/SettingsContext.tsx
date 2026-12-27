import React, { createContext, useContext, useState, useEffect, useRef, useCallback, ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/tauri';
import { configureFfmpeg, installedBuilds, type SetupRequest } from '../services/FFmpegFinder';
import { checkFfmpegStatus, type FfmpegStatus, type GpuCompatibility } from '../utils/ffmpeg';
import { isMacOS } from '../utils/platform';
import { sanitizeRenderMode } from '../services/RenderScheduler';
import RenderService from '../services/RenderService';
import { prepareMain } from '../glass/webgl/renderer';
import { generateTheme, newThemeSeed } from '../utils/proceduralTheme';
import { getRandomThemeName, PROCEDURAL_THEME } from '../utils/themeUtils';
import { DEFAULT_RECENT_VIDEOS, type RecentVideoSettings } from '../utils/recentVideos';

export type ScreenAnimationType = 'default' | 'soft-blur' | 'physics' | 'scale-fade' | 'none';

export interface AppSettings {
  theme: string;
  // Session only. The persisted theme name selects a fresh seed on launch.
  sessionTheme?: ReturnType<typeof generateTheme>;
  modifiedTheme: boolean;
  randomTheme: boolean;
  language: string;
  ffmpeg_path: string;
  ffprobe_path: string;
  output_suffix: string;
  use_background_image: boolean;
  background_image_path: string;
  glassOpacity: number;
  glassBlur: number;
  default_video_codec: string;
  default_audio_codec: string;
  gpuAvailable: boolean;
  renderMode: string;
  screenAnimation: ScreenAnimationType;
  ecoMode: boolean;
  proxyMode: 'auto' | 'always' | 'disabled';
  proxyUrl: string;
  recentVideos: RecentVideoSettings;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  theme: 'light',
  modifiedTheme: false,
  randomTheme: false,
  language: 'ru',
  ffmpeg_path: 'ffmpeg',
  ffprobe_path: 'ffprobe',
  output_suffix: '_szhatoe',
  use_background_image: false,
  background_image_path: '',
  glassOpacity: 15,
  glassBlur: 12,
  default_video_codec: 'h264',
  default_audio_codec: 'aac',
  gpuAvailable: false,
  renderMode: 'cpu',
  screenAnimation: 'default',
  ecoMode: false,
  proxyMode: 'auto',
  proxyUrl: '',
  recentVideos: DEFAULT_RECENT_VIDEOS,
};

async function checkGpuCompatibility(): Promise<GpuCompatibility> {
  try {
    return await invoke<GpuCompatibility>('check_gpu_compatibility');
  } catch (error) {
    return { available: false, ffmpegReady: false, diagnostic: String(error) };
  }
}

// React StrictMode can mount twice. Share only the in-flight startup scan.
let startup: Promise<FfmpegStatus | null> | null = null;
function initializeFfmpeg() {
  startup ??= configureFfmpeg({ kind: 'startup' })
    .catch(error => {
      console.warn('FFmpeg discovery failed:', error);
      return checkFfmpegStatus().catch(() => null);
    })
    .finally(() => { startup = null; });
  return startup;
}

interface SettingsContextType {
  settings: AppSettings;
  isLoaded: boolean;
  updateSettings: (partial: Partial<AppSettings>, immediate?: boolean) => void;
  flushSettings: () => Promise<void>;
  gpuCompatibility: GpuCompatibility | null;
  ffmpegStatus: FfmpegStatus | null;
  setupBusy: boolean;
  setupFfmpeg: (request: SetupRequest) => Promise<GpuCompatibility>;
  screenAnimation: ScreenAnimationType;
  setScreenAnimation: (animation: ScreenAnimationType) => void;
}

const SettingsContext = createContext<SettingsContextType | undefined>(undefined);

interface SettingsProviderProps {
  children: ReactNode;
}

export const SettingsProvider: React.FC<SettingsProviderProps> = ({ children }) => {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [settingsReady, setSettingsReady] = useState(false);
  const [isLoaded, setIsLoaded] = useState<boolean>(false);
  const [gpuCompatibility, setGpuCompatibility] = useState<GpuCompatibility | null>(null);
  const settingsRef = useRef<AppSettings>(DEFAULT_APP_SETTINGS);
  settingsRef.current = settings;

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [ffmpegStatus, setFfmpegStatus] = useState<FfmpegStatus | null>(null);
  const [setupBusy, setSetupBusy] = useState(false);
  const setupRunning = useRef(false);

  // Write current in-memory settings to settings.json on disk
  const persistToDisk = useCallback(async (data: AppSettings) => {
    try {
      await invoke('save_settings', {
        settings: {
          theme: data.theme,
          modifiedTheme: data.modifiedTheme,
          randomTheme: data.randomTheme,
          language: data.language,
          ffmpeg_path: data.ffmpeg_path,
          ffprobe_path: data.ffprobe_path,
          output_suffix: data.output_suffix,
          use_background_image: data.use_background_image,
          background_image_path: data.background_image_path,
          glassOpacity: data.glassOpacity,
          glassBlur: data.glassBlur,
          default_video_codec: data.default_video_codec,
          default_audio_codec: data.default_audio_codec,
          gpuAvailable: data.gpuAvailable,
          renderMode: data.renderMode,
          screenAnimation: data.screenAnimation,
          ecoMode: data.ecoMode,
          proxyMode: data.proxyMode || 'auto',
          proxyUrl: data.proxyUrl || '',
          recentVideos: data.recentVideos,
        },
      });
    } catch (error) {
      console.error('[SettingsContext] Failed to persist settings:', error);
    }
  }, []);

  // Load settings on app startup
  useEffect(() => {
    let active = true;
    const loadSettings = async () => {
      try {
        const discovery = initializeFfmpeg();
        const raw = await invoke<any>('load_settings').catch((error) => {
          console.error('[SettingsContext] Failed to load settings:', error);
          return DEFAULT_APP_SETTINGS;
        });
        if (!active) return;

        const isRandomTheme = !!(raw.randomTheme ?? raw.random_theme ?? DEFAULT_APP_SETTINGS.randomTheme);
        let activeTheme = raw.theme || DEFAULT_APP_SETTINGS.theme;

        if (isRandomTheme) {
          activeTheme = getRandomThemeName(activeTheme);
        }

        const normalized: AppSettings = {
          theme: activeTheme,
          sessionTheme: activeTheme === PROCEDURAL_THEME ? generateTheme(newThemeSeed()) : undefined,
          modifiedTheme: raw.modifiedTheme ?? raw.modified_theme ?? DEFAULT_APP_SETTINGS.modifiedTheme,
          randomTheme: isRandomTheme,
          language: raw.language || DEFAULT_APP_SETTINGS.language,
          ffmpeg_path: raw.ffmpeg_path || DEFAULT_APP_SETTINGS.ffmpeg_path,
          ffprobe_path: raw.ffprobe_path || DEFAULT_APP_SETTINGS.ffprobe_path,
          output_suffix: raw.output_suffix ?? DEFAULT_APP_SETTINGS.output_suffix,
          use_background_image: !!raw.use_background_image,
          background_image_path: raw.background_image_path || '',
          glassOpacity: raw.glassOpacity ?? raw.glass_opacity ?? DEFAULT_APP_SETTINGS.glassOpacity,
          glassBlur: raw.glassBlur ?? raw.glass_blur ?? DEFAULT_APP_SETTINGS.glassBlur,
          default_video_codec: raw.default_video_codec || DEFAULT_APP_SETTINGS.default_video_codec,
          default_audio_codec: raw.default_audio_codec || DEFAULT_APP_SETTINGS.default_audio_codec,
          gpuAvailable: !!raw.gpuAvailable,
          renderMode: raw.renderMode || DEFAULT_APP_SETTINGS.renderMode,
          screenAnimation: (raw.screenAnimation || raw.screen_animation || DEFAULT_APP_SETTINGS.screenAnimation) as ScreenAnimationType,
          ecoMode: !!(raw.ecoMode ?? raw.eco_mode ?? DEFAULT_APP_SETTINGS.ecoMode),
          proxyMode: (raw.proxyMode || raw.proxy_mode || DEFAULT_APP_SETTINGS.proxyMode) as 'auto' | 'always' | 'disabled',
          proxyUrl: raw.proxyUrl ?? raw.proxy_url ?? DEFAULT_APP_SETTINGS.proxyUrl,
          recentVideos: {
            enabled: raw.recentVideos?.enabled ?? DEFAULT_RECENT_VIDEOS.enabled,
            includeDownloads: raw.recentVideos?.includeDownloads ?? DEFAULT_RECENT_VIDEOS.includeDownloads,
            folders: raw.recentVideos?.folders ?? DEFAULT_RECENT_VIDEOS.folders,
          },
        };
        // Mount once the saved appearance is known, without waiting for hardware.
        // Start the worker alongside the first React render, once ECO is known.
        if (!normalized.ecoMode) prepareMain();
        settingsRef.current = normalized;
        setSettings(normalized);
        setSettingsReady(true);

        const status = await discovery;
        if (!active) return;
        const compatibility = status?.gpu ?? await checkGpuCompatibility();
        if (!active) return;
        const gpuAvailable = compatibility.available;
        const current = settingsRef.current;
        const renderMode = sanitizeRenderMode(current.renderMode, isMacOS(), gpuAvailable);
        const ready = {
          ...current, gpuAvailable, renderMode,
          ffmpeg_path: status?.ffmpeg_path || current.ffmpeg_path,
          ffprobe_path: status?.ffprobe_path || current.ffprobe_path,
        };
        RenderService.setGpuAvailability(gpuAvailable);
        RenderService.setRenderMode(renderMode);
        settingsRef.current = ready;
        setSettings(ready);
        setFfmpegStatus(status && { ...status, gpu: compatibility });
        setGpuCompatibility(compatibility);
        setIsLoaded(true);

        if (isRandomTheme && activeTheme !== raw.theme) {
          void persistToDisk(ready);
        }
      } catch (error) {
        console.error('[SettingsContext] Failed to load settings:', error);
        if (active) {
          setSettingsReady(true);
          setIsLoaded(true);
        }
      }
    };

    loadSettings();
    return () => { active = false; };
  }, [persistToDisk]);

  // Flush any pending debounced changes on unmount or beforeunload
  useEffect(() => {
    const handleBeforeUnload = () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        void persistToDisk(settingsRef.current);
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        void persistToDisk(settingsRef.current);
      }
    };
  }, [persistToDisk]);

  const updateSettings = useCallback(
    (partial: Partial<AppSettings>, immediate: boolean = false) => {
      const next = { ...settingsRef.current, ...partial };
      if (partial.renderMode !== undefined) {
        next.renderMode = sanitizeRenderMode(partial.renderMode, isMacOS(), next.gpuAvailable);
      }
      settingsRef.current = next;
      setSettings(next);

      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }

      if (immediate) {
        void persistToDisk(next);
      } else {
        saveTimerRef.current = setTimeout(() => {
          saveTimerRef.current = null;
          void persistToDisk(settingsRef.current);
        }, 600);
      }
    },
    [persistToDisk]
  );

  const flushSettings = useCallback(async () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    await persistToDisk(settingsRef.current);
  }, [persistToDisk]);

  const setupFfmpeg = useCallback(async (request: SetupRequest) => {
    if (setupRunning.current) throw new Error('FFmpeg setup is already running');
    setupRunning.current = true;
    setSetupBusy(true);
    try {
      const status = await configureFfmpeg(request);
      // Both rendering and this check now read the exact pair saved in ffmpeg.json.
      const result = status.gpu ?? await checkGpuCompatibility();
      RenderService.setGpuAvailability(result.available);
      setFfmpegStatus(previous => ({
        ...status,
        gpu: result,
        builds: previous && (request.kind === 'manual' || !status.builds)
          ? installedBuilds(previous) : status.builds,
      }));
      setGpuCompatibility(result);
      updateSettings({
        ffmpeg_path: status.ffmpeg_path,
        ffprobe_path: status.ffprobe_path,
        gpuAvailable: result.available,
        renderMode: RenderService.getRenderMode(),
      }, true);
      return result;
    } finally {
      setupRunning.current = false;
      setSetupBusy(false);
    }
  }, [updateSettings]);

  const setScreenAnimation = useCallback(
    (animation: ScreenAnimationType) => {
      updateSettings({ screenAnimation: animation }, true);
    },
    [updateSettings]
  );

  return (
    <SettingsContext.Provider
      value={{
        settings,
        isLoaded,
        updateSettings,
        flushSettings,
        gpuCompatibility,
        ffmpegStatus,
        setupBusy,
        setupFfmpeg,
        screenAnimation: settings.screenAnimation,
        setScreenAnimation,
      }}
    >
      {settingsReady && children}
    </SettingsContext.Provider>
  );
};

export const useSettings = (): SettingsContextType => {
  const context = useContext(SettingsContext);
  if (!context) {
    throw new Error('useSettings must be used within a SettingsProvider');
  }
  return context;
};

export default SettingsContext;
