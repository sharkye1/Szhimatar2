import React, { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/tauri';
import { open } from '@tauri-apps/api/dialog';
import { useLanguage } from '../contexts/LanguageContext';
import { useTheme } from '../contexts/ThemeContext';
import { useSettings, ScreenAnimationType } from '../contexts/SettingsContext';
import { FfmpegManager } from '../components/FfmpegManager';
import { VideoGuide } from '../components/VideoGuide';
import { APP_VERSION } from '../version';
import { UpdateService, UpdateState } from '../services/UpdateService';
import { AlertTriangle, FolderOpen, Plus, Minus, Shuffle, Check } from 'lucide-react';
import { NetworkProxySettings } from '../components/NetworkProxySettings';
import { RecentVideoSettings } from '../components/RecentVideoSettings';
import { isMacOS } from '../utils/platform';
import { PROCEDURAL_THEME, ROSEA_THEME_NAME } from '../utils/themeUtils';
import '../styles/SettingsWindow.css';

interface GeneralSettingsProps {
  onBack: () => void;
  focusGpu?: boolean;
}

const GeneralSettings: React.FC<GeneralSettingsProps> = ({ onBack, focusGpu = false }) => {
  const { t, isEmp } = useLanguage();
  const { theme, setTheme, setRandomTheme, regenerate } = useTheme();
  const { settings, isLoaded, updateSettings, flushSettings } = useSettings();
  const isMac = isMacOS();

  const ffmpegSettingsRef = useRef<HTMLDivElement>(null);
  const [showLogsWarning, setShowLogsWarning] = useState(false);
  const [logsPath, setLogsPath] = useState<string>('');
  const [warningTimer, setWarningTimer] = useState<number>(9);
  const [contextMenuStatus, setContextMenuStatus] = useState<{
    enabled: boolean;
    exe_valid: boolean;
    loading: boolean;
  }>({ enabled: false, exe_valid: false, loading: !isMac });

  // Update state
  const [updateState, setUpdateState] = useState<UpdateState>(UpdateService.getState());
  const [showRestartPrompt, setShowRestartPrompt] = useState(false);

  useEffect(() => {
    loadLogsPath();
    if (!isMac) {
      checkContextMenuStatus();
    }

    // Subscribe to update state changes
    const unsubscribe = UpdateService.subscribe(setUpdateState);

    // Initialize update service (silent check on mount)
    UpdateService.checkSilently();

    return () => {
      unsubscribe();
      void flushSettings();
    };
  }, [flushSettings]);

  const handleBack = async () => {
    await flushSettings();
    onBack();
  };

  useEffect(() => {
    if (focusGpu && isLoaded) {
      ffmpegSettingsRef.current?.focus();
      ffmpegSettingsRef.current?.scrollIntoView({ block: 'start' });
    }
  }, [focusGpu, isLoaded]);

  const loadLogsPath = async () => {
    try {
      const path = await invoke<string>('get_logs_path');
      setLogsPath(path);
    } catch (error) {
      console.error('Failed to load logs path:', error);
    }
  };

  const checkContextMenuStatus = async () => {
    if (isMac) return;
    try {
      const status = await invoke<{
        enabled: boolean;
        exe_valid: boolean;
      }>('check_context_menu_status');
      setContextMenuStatus({
        enabled: status.enabled,
        exe_valid: status.exe_valid,
        loading: false,
      });
    } catch (error) {
      console.error('Failed to check context menu status:', error);
      setContextMenuStatus({ enabled: false, exe_valid: false, loading: false });
    }
  };

  const handleAddContextMenu = async () => {
    if (isMac) return;
    try {
      await invoke('add_context_menu');
      await checkContextMenuStatus();
      alert(t('contextMenu.added'));
    } catch (error: unknown) {
      const errorStr = typeof error === 'string' ? error : String(error);
      if (errorStr === 'ADMIN_REQUIRED' || errorStr.includes('ADMIN_REQUIRED')) {
        alert(t('contextMenu.adminRequired'));
      } else {
        console.error('Failed to add context menu:', error);
        alert(t('contextMenu.errorAdding'));
      }
    }
  };

  const handleRemoveContextMenu = async () => {
    if (isMac) return;
    try {
      await invoke('remove_context_menu');
      await checkContextMenuStatus();
      alert(t('contextMenu.removed'));
    } catch (error: unknown) {
      const errorStr = typeof error === 'string' ? error : String(error);
      if (errorStr === 'ADMIN_REQUIRED' || errorStr.includes('ADMIN_REQUIRED')) {
        alert(t('contextMenu.adminRequired'));
      } else {
        console.error('Failed to remove context menu:', error);
        alert(t('contextMenu.errorRemoving'));
      }
    }
  };

  const handleShowLogsWarning = () => {
    setShowLogsWarning(true);
    setWarningTimer(9);
    const interval = setInterval(() => {
      setWarningTimer((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  };

  const handleConfirmViewLogs = async () => {
    try {
      await invoke('open_logs_folder');
      setShowLogsWarning(false);
    } catch (error) {
      console.error('Failed to open logs folder:', error);
      alert(t('logs.errorOpening'));
    }
  };

  // Update handlers
  const handleCheckUpdate = async () => {
    await UpdateService.checkForUpdates();
  };

  const handleInstallUpdate = async () => {
    const downloaded = await UpdateService.installUpdate();
    if (downloaded) {
      setShowRestartPrompt(true);
    }
  };

  const handleRestartApp = async () => {
    await UpdateService.applyUpdate();
  };

  return (
    <div className="settings-window fade-in" style={{ color: theme.colors.text }}>
      <header className="settings-header" style={{ borderColor: theme.colors.border }}>
        <button onClick={handleBack} className="back-button" style={{ color: theme.colors.primary }}>
          ← {t('buttons.back')}
        </button>
        <h1>{t('settings.title')}</h1>
      </header>

      <div className="settings-content settings-sections">
        <section className="settings-section" aria-labelledby="appearance-heading">
        <h2 id="appearance-heading">{t('settings.groups.appearance', 'Appearance and language')}</h2>
        {/* Horizontal layout for theme, language, and screen animation */}
        <div className="setting-row">
          <div className="setting-group">
            <label htmlFor="app-theme">{t('settings.theme')}</label>
            <select
              id="app-theme"
              value={settings.randomTheme ? 'random' : settings.theme}
              onChange={e => e.target.value === 'random' ? setRandomTheme(true) : setTheme(e.target.value)}
            >
              <option value="random">{t('settings.randomPreset')}</option>
              <option value={PROCEDURAL_THEME}>{t('settings.procedural')}</option>
              <option value="light">{t('settings.themeNames.light')}</option>
              <option value="dark-red">{t('settings.themeNames.darkRed')}</option>
              <option value="blue-ocean">{t('settings.themeNames.blueOcean')}</option>
              <option value="dark-blue">{t('settings.themeNames.darkBlue')}</option>
              <option value="dark-gray">{t('settings.themeNames.darkGray')}</option>
              <option value="dark-orange">{t('settings.themeNames.darkOrange')}</option>
              <option value="dark-green">{t('settings.themeNames.darkGreen')}</option>
              <option value="purple-pink">{t('settings.themeNames.purplePink')}</option>
              <option value="pink">{t('settings.themeNames.pink')}</option>
              <option value="sunny-yellow">{t('settings.themeNames.sunnyYellow')}</option>
              <option value="mint-glass">{t('settings.themeNames.mintGlass')}</option>
              <option value="paper-sepia">{t('settings.themeNames.paperSepia')}</option>
              <option value="nord-soft">{t('settings.themeNames.nordSoft')}</option>
              <option value="graphite-light">{t('settings.themeNames.graphiteLight')}</option>
              <option value="amoled-night">{t('settings.themeNames.amoledNight')}</option>
              <option value="catppuccin-mocha">{t('settings.themeNames.catppuccinMocha')}</option>
              <option value="everforest">{t('settings.themeNames.everforest')}</option>
              <option value="tokyo-night">{t('settings.themeNames.tokyoNight')}</option>
              <option value="warm-amber">{t('settings.themeNames.warmAmber')}</option>
              <option value={ROSEA_THEME_NAME}>Rosea</option>
            </select>
            {settings.sessionTheme && (
              <form className="theme-seed" key={settings.sessionTheme.seed} onSubmit={event => {
                event.preventDefault();
                const field = event.currentTarget.elements.namedItem('seed') as HTMLInputElement;
                regenerate(field.valueAsNumber);
              }}>
                <label htmlFor="theme-seed">{t('settings.themeSeed')}</label>
                <input id="theme-seed" name="seed" type="number" min={0} max={4294967295}
                  required defaultValue={settings.sessionTheme.seed} />
                <button type="submit" title={t('settings.applySeed')} aria-label={t('settings.applySeed')}>
                  <Check size={16} />
                </button>
                <button type="button" onClick={() => regenerate()} title={t('settings.regenerate')}
                  aria-label={t('settings.regenerate')}>
                  <Shuffle size={16} />
                </button>
              </form>
            )}
            {(settings.sessionTheme || settings.randomTheme) && (
              <small className="theme-mode-hint">{t('settings.autoThemeHint')}</small>
            )}
            <label className="checkbox-label">
              <input type="checkbox" checked={settings.modifiedTheme}
                onChange={e => updateSettings({ modifiedTheme: e.target.checked }, true)} />
              {t('settings.modifiedTheme')}
            </label>
          </div>

          <div className="setting-group">
            <label htmlFor="settings-language">{t('settings.language')}</label>
            <select id="settings-language"
              value={settings.language}
              onChange={(e) => updateSettings({ language: e.target.value }, true)}
            >
              <option value="ru">Русский</option>
              <option value="en">English</option>
              <option value="ch">中文</option>
              <option value="eo">Esperanto</option>
              <option value="my">Medžuslovjansky</option>
              <option value="vz">🦖Взрывной😰</option>
              <option value="emp">    </option>
            </select>
          </div>

          <div className="setting-group">
            <label htmlFor="settings-animation">{t('settings.screenAnimation')}</label>
            <select id="settings-animation"
              value={settings.screenAnimation}
              onChange={(e) => updateSettings({ screenAnimation: e.target.value as ScreenAnimationType }, true)}
            >
              <option value="default">{t('settings.animations.default')}</option>
              <option value="soft-blur">{t('settings.animations.softBlur')}</option>
              <option value="physics">{t('settings.animations.physics')}</option>
              <option value="scale-fade">{t('settings.animations.scaleFade')}</option>
              <option value="none">{t('settings.animations.none')}</option>
            </select>
          </div>
        </div>

        </section>
        <section className="settings-section" aria-labelledby="general-heading">
        <h2 id="general-heading">{t('settings.groups.general', 'General')}</h2>
        <RecentVideoSettings />

        {/* Eco Mode toggle */}
        <div className="setting-group">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <span style={{ fontWeight: 600, fontSize: '14px' }}>{t('settings.ecoMode')}</span>
              <span style={{ fontSize: '12px', color: theme.colors.textSecondary }}>
                {t('settings.ecoModeDescription')}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <button
                type="button"
                role="switch"
                aria-label={t('settings.ecoMode')}
                aria-checked={settings.ecoMode}
                onClick={() => updateSettings({ ecoMode: !settings.ecoMode }, true)}
                style={{
                  width: 56,
                  height: 30,
                  borderRadius: 30,
                  border: `1px solid ${settings.ecoMode ? theme.colors.primary : theme.colors.borderStrong}`,
                  background: settings.ecoMode ? theme.colors.primary : 'rgba(var(--theme-bg-rgb), 0.3)',
                  position: 'relative',
                  transition: 'all 0.22s ease',
                  padding: 0,
                  flexShrink: 0,
                  cursor: 'pointer',
                }}
                title={t('settings.ecoMode')}
              >
                <span
                  style={{
                    position: 'absolute',
                    top: 3,
                    left: settings.ecoMode ? 29 : 3,
                    width: 22,
                    height: 22,
                    borderRadius: '50%',
                    background: settings.ecoMode ? theme.colors.background : theme.colors.borderStrong,
                    boxShadow: '0 2px 8px rgba(0, 0, 0, 0.35)',
                    transition: 'left 0.22s ease',
                  }}
                />
              </button>
              <span style={{ minWidth: 60, fontSize: '13px', fontWeight: 500 }}>
                {settings.ecoMode ? t('settings.ecoModeEnabled') : t('settings.ecoModeDisabled')}
              </span>
            </div>
          </div>
        </div>

        </section>
        <section className="settings-section" aria-labelledby="background-heading">
        <h2 id="background-heading">{t('settings.groups.background', 'Background')}</h2>
        <div className="setting-row">
          <div className="setting-group">
            <label>{t('settings.backgroundSource')}</label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <button
                type="button"
                role="switch"
                aria-label={t('settings.backgroundSource')}
                aria-checked={settings.use_background_image}
                onClick={() => updateSettings({ use_background_image: !settings.use_background_image }, true)}
                style={{
                  width: 56,
                  height: 30,
                  borderRadius: 30,
                  border: `1px solid ${settings.use_background_image ? theme.colors.primary : theme.colors.borderStrong}`,
                  background: settings.use_background_image ? theme.colors.primary : 'rgba(var(--theme-bg-rgb), 0.3)',
                  position: 'relative',
                  transition: 'all 0.22s ease',
                  padding: 0,
                  flexShrink: 0,
                }}
                title={t('settings.backgroundSource')}
              >
                <span
                  style={{
                    position: 'absolute',
                    top: 3,
                    left: settings.use_background_image ? 29 : 3,
                    width: 22,
                    height: 22,
                    borderRadius: '50%',
                    background: settings.use_background_image ? theme.colors.background : theme.colors.borderStrong,
                    boxShadow: '0 2px 8px rgba(0, 0, 0, 0.35)',
                    transition: 'left 0.22s ease',
                  }}
                />
              </button>
              <span>
                {settings.use_background_image ? t('settings.useImageBackground') : t('settings.useThemeBackground')}
              </span>
            </div>
          </div>

          <div className="setting-group" style={{ flex: '2 1 340px' }}>
            <label htmlFor="settings-background-image">{t('settings.backgroundImage')}</label>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                id="settings-background-image"
                type="text"
                value={settings.background_image_path}
                onChange={(e) => updateSettings({ background_image_path: e.target.value }, true)}
                placeholder={t('settings.noBackgroundImage')}
                disabled={!settings.use_background_image}
                style={{ flex: 1 }}
              />
              <button
                type="button"
                onClick={async () => {
                  const selected = await open({
                    multiple: false,
                    filters: [
                      {
                        name: 'Images',
                        extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'],
                      },
                    ],
                  });

                  if (selected && typeof selected === 'string') {
                    updateSettings({ background_image_path: selected }, true);
                  }
                }}
                disabled={!settings.use_background_image}
                style={{
                  background: settings.use_background_image ? 'var(--fill-primary)' : theme.colors.surfaceRaised,
                  color: settings.use_background_image ? 'var(--color-on-primary)' : theme.colors.textSecondary,
                  padding: '8px 12px',
                  border: 'none',
                  borderRadius: 4,
                  cursor: settings.use_background_image ? 'pointer' : 'not-allowed',
                }}
              >
                {t('settings.chooseBackgroundImage')}
              </button>
            </div>
          </div>
        </div>

        {/* Glass effect controls for the image backdrop */}
        <section
          className="setting-details"
          style={{
            filter: settings.use_background_image ? undefined : 'grayscale(1)',
            pointerEvents: settings.use_background_image ? 'auto' : 'none',
          }}
        >
          <h3 style={{ fontSize: '14px', opacity: 0.9 }}>{t('settings.imageEffects')}</h3>
          <div className="setting-row">
            <div className="setting-group">
              <label htmlFor="settings-image-opacity">
                {t('settings.glassOpacity')}{isEmp ? '' : ` (${settings.glassOpacity}%)`}
              </label>
              <div className="slider-with-label">
                <span style={{ fontSize: 12, color: theme.colors.textSecondary }}>{isEmp ? '' : '0%'}</span>
                <input
                  id="settings-image-opacity"
                  type="range"
                  disabled={!settings.use_background_image}
                  min="0"
                  max="100"
                  value={settings.glassOpacity}
                  onChange={(e) => updateSettings({ glassOpacity: Number(e.target.value) })}
                  style={{ accentColor: theme.colors.primary }}
                />
                <span style={{ fontSize: 12, color: theme.colors.textSecondary }}>{isEmp ? '' : '100%'}</span>
              </div>
            </div>

            <div className="setting-group">
              <label htmlFor="settings-image-blur">
                {t('settings.glassBlur')}{isEmp ? '' : ` (${settings.glassBlur}px)`}
              </label>
              <div className="slider-with-label">
                <span style={{ fontSize: 12, color: theme.colors.textSecondary }}>{isEmp ? '' : '0px'}</span>
                <input
                  id="settings-image-blur"
                  type="range"
                  disabled={!settings.use_background_image}
                  min="0"
                  max="40"
                  value={settings.glassBlur}
                  onChange={(e) => updateSettings({ glassBlur: Number(e.target.value) })}
                  style={{ accentColor: theme.colors.primary }}
                />
                <span style={{ fontSize: 12, color: theme.colors.textSecondary }}>{isEmp ? '' : '40px'}</span>
              </div>
            </div>
          </div>
        </section>

        </section>
        <section className="settings-section" aria-labelledby="encoding-heading">
        <h2 id="encoding-heading">{t('settings.groups.encoding', 'Compression and encoding')}</h2>
        <div className="setting-group">
          <label htmlFor="settings-output-suffix">{t('settings.outputSuffix')}</label>
          <input id="settings-output-suffix"
            type="text"
            value={settings.output_suffix}
            onChange={(e) => updateSettings({ output_suffix: e.target.value })}
            placeholder={isEmp ? '' : '_szhatoe'}
          />
        </div>

        {isLoaded && (
          <div className="setting-group" ref={ffmpegSettingsRef} tabIndex={-1} aria-label={t('ffmpeg.setup')}>
            <FfmpegManager onContinue={handleBack} />
          </div>
        )}

        </section>
        <section className="settings-section" aria-labelledby="system-heading">
        <h2 id="system-heading">{t('settings.groups.system', 'System and network')}</h2>
        {/* Context Menu Section (Windows only) */}
        {!isMac && (
          <div className="setting-group">
            <label>{t('contextMenu.title')}</label>
            <div className="setting-details">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ color: theme.colors.textSecondary }}>{t('contextMenu.status')}</span>
                {contextMenuStatus.loading ? (
                  <span style={{ color: theme.colors.textSecondary }}>...</span>
                ) : (
                  <span
                    style={{
                      color:
                        contextMenuStatus.enabled && contextMenuStatus.exe_valid
                          ? theme.colors.success
                          : contextMenuStatus.enabled && !contextMenuStatus.exe_valid
                          ? theme.colors.warning || '#f59e0b'
                          : theme.colors.error,
                    }}
                  >
                    {contextMenuStatus.enabled && contextMenuStatus.exe_valid
                      ? t('contextMenu.statusAdded')
                      : contextMenuStatus.enabled && !contextMenuStatus.exe_valid
                      ? t('contextMenu.statusInvalid')
                      : t('contextMenu.statusNotAdded')}
                  </span>
                )}
              </div>

              {contextMenuStatus.enabled && !contextMenuStatus.exe_valid && (
                <div
                  style={{
                    padding: 8,
                    background: (theme.colors.warning || '#f59e0b') + '20',
                    borderRadius: 4,
                    fontSize: 13,
                    color: theme.colors.text,
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <AlertTriangle size={16} strokeWidth={2} /> {t('contextMenu.exeMovedWarning')}
                </div>
              )}

              <button
                onClick={contextMenuStatus.enabled ? handleRemoveContextMenu : handleAddContextMenu}
                disabled={contextMenuStatus.loading}
                style={{
                  background: contextMenuStatus.enabled ? 'var(--fill-error)' : 'var(--fill-primary)',
                  color: contextMenuStatus.enabled ? 'var(--color-on-error)' : 'var(--color-on-primary)',
                  padding: '10px 14px',
                  border: 'none',
                  borderRadius: 6,
                  cursor: contextMenuStatus.loading ? 'not-allowed' : 'pointer',
                  opacity: contextMenuStatus.loading ? 0.7 : 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                }}
              >
                {contextMenuStatus.enabled ? (
                  <>
                    <Minus size={16} strokeWidth={1.5} /> {t('contextMenu.remove')}
                  </>
                ) : (
                  <>
                    <Plus size={16} strokeWidth={1.5} /> {t('contextMenu.add')}
                  </>
                )}
              </button>

              <div style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                {t('contextMenu.description')}
              </div>
            </div>
          </div>
        )}

        <VideoGuide title={t('videoGuide.title')} />

        {/* Network & Proxy Settings */}
        <NetworkProxySettings />

        </section>
        <section className="settings-section" aria-labelledby="about-heading">
        <h2 id="about-heading">{t('settings.groups.about', 'About and diagnostics')}</h2>
        <div className="setting-group">
          <label>{t('logs.title')}</label>
          <div className="setting-details">
            <button
              onClick={handleShowLogsWarning}
              style={{
                background: 'var(--fill-primary)',
                color: 'var(--color-on-primary)',
                padding: '10px 14px',
                border: 'none',
                borderRadius: 6,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '6px',
              }}
            >
              <FolderOpen size={16} strokeWidth={1.5} /> {t('logs.viewFolder')}
            </button>
          </div>
        </div>

        <div className="setting-group">
          <label>{t('app.version')}</label>
          <div className="setting-details">
            {/* Current version */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ color: theme.colors.textSecondary }}>v{APP_VERSION}</span>

              {/* Check for updates button */}
              <button
                onClick={handleCheckUpdate}
                disabled={updateState.status === 'checking' || updateState.status === 'downloading'}
                style={{
                  background: 'transparent',
                  color: theme.colors.primary,
                  border: 'none',
                  cursor:
                    updateState.status === 'checking' || updateState.status === 'downloading'
                      ? 'not-allowed'
                      : 'pointer',
                  fontSize: 13,
                  opacity: updateState.status === 'checking' ? 0.7 : 1,
                  padding: '4px 8px',
                }}
              >
                {updateState.status === 'checking'
                  ? t('update.checking')
                  : t('update.checkForUpdates')}
              </button>
            </div>

            {/* Update available */}
            {updateState.status === 'update-available' && updateState.info && (
              <div
                style={{
                  padding: 12,
                  background: theme.colors.primary + '15',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 8,
                  }}
                >
                  <div>
                    <span style={{ color: theme.colors.textSecondary }}>
                      v{updateState.info.currentVersion}
                    </span>
                    <span style={{ margin: '0 8px', color: theme.colors.primary }}>→</span>
                    <span style={{ color: theme.colors.primary, fontWeight: 600 }}>
                      v{updateState.info.newVersion}
                    </span>
                  </div>
                  <button
                    onClick={handleInstallUpdate}
                    style={{
                      background: 'var(--fill-primary)',
                      color: 'var(--color-on-primary)',
                      border: 'none',
                      borderRadius: 4,
                      padding: '6px 12px',
                      cursor: 'pointer',
                      fontSize: 13,
                      fontWeight: 500,
                    }}
                  >
                    {t('update.install')}
                  </button>
                </div>
                {updateState.info.releaseNotes && (
                  <div
                    style={{
                      fontSize: 12,
                      color: theme.colors.textSecondary,
                      maxHeight: 60,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {updateState.info.releaseNotes.slice(0, 150)}
                    {updateState.info.releaseNotes.length > 150 && '...'}
                  </div>
                )}
              </div>
            )}

            {/* Downloading progress */}
            {updateState.status === 'downloading' && (
              <div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    color: theme.colors.primary,
                  }}
                >
                  <span
                    style={{
                      display: 'inline-block',
                      width: 14,
                      height: 14,
                      border: `2px solid ${theme.colors.primary}`,
                      borderTopColor: 'transparent',
                      borderRadius: '50%',
                      animation: 'spin 1s linear infinite',
                    }}
                  />
                  {t('update.downloading')}
                  {updateState.progress && updateState.progress.percent > 0 && (
                    <span style={{ marginLeft: 8 }}>
                      {updateState.progress.percent}%
                    </span>
                  )}
                </div>
                {/* Progress bar */}
                {updateState.progress && updateState.progress.total > 0 && (
                  <div
                    style={{
                      marginTop: 8,
                      height: 4,
                      background: theme.colors.border,
                      borderRadius: 2,
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        height: '100%',
                        width: `${updateState.progress.percent}%`,
                        background: 'var(--fill-primary)',
                        transition: 'width 0.3s ease',
                      }}
                    />
                  </div>
                )}
              </div>
            )}

            {/* Ready to install */}
            {updateState.status === 'ready-to-install' && (
              <div
                style={{
                  padding: 12,
                  background: theme.colors.success + '15',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    color: theme.colors.success,
                  }}
                >
                  <span>✓ {t('update.readyToInstall')}</span>
                  <button
                    onClick={() => setShowRestartPrompt(true)}
                    style={{
                      background: 'var(--fill-success)',
                      color: 'var(--color-on-success)',
                      border: 'none',
                      borderRadius: 4,
                      padding: '6px 12px',
                      cursor: 'pointer',
                      fontSize: 13,
                      fontWeight: 500,
                    }}
                  >
                    {t('update.restartNow')}
                  </button>
                </div>
              </div>
            )}

            {/* Up to date message */}
            {updateState.status === 'up-to-date' && (
              <div
                style={{
                  fontSize: 13,
                  color: theme.colors.success,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                ✓ {t('update.upToDate')}
              </div>
            )}

            {/* Error message */}
            {updateState.status === 'error' && updateState.error && (
              <div
                style={{
                  fontSize: 13,
                  color: theme.colors.error,
                  padding: 8,
                  background: theme.colors.error + '15',
                  borderRadius: 4,
                }}
              >
                {updateState.error}
              </div>
            )}
          </div>
        </div>

        </section>
        {/* Logs Warning Modal */}
        {showLogsWarning && (
          <div
            style={{
              position: 'fixed',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              background: 'rgba(0, 0, 0, 0.7)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              zIndex: 1000,
            }}
          >
            <div
              style={{
                background: theme.colors.background,
                borderRadius: 12,
                padding: 24,
                maxWidth: 500,
                width: '90%',
                border: `2px solid ${theme.colors.error}`,
              }}
            >
              <h2
                style={{
                  marginTop: 0,
                  color: theme.colors.error,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                }}
              >
                <AlertTriangle size={20} strokeWidth={2} /> {t('logs.warningTitle')}
              </h2>
              <p style={{ lineHeight: 1.6, color: theme.colors.text }}>
                {t('logs.warningMessage')}
              </p>

              {logsPath && (
                <div
                  className="glass-card"
                  style={{
                    marginTop: 16,
                    padding: 12,
                    borderRadius: 6,
                    filter: warningTimer > 0 ? 'blur(8px)' : 'none',
                    opacity: warningTimer > 0 ? 0.3 : 1,
                    transition: 'filter 0.3s ease, opacity 0.3s ease',
                    pointerEvents: warningTimer > 0 ? 'none' : 'auto',
                  }}
                >
                  <div
                    style={{
                      fontSize: 12,
                      color: theme.colors.textSecondary,
                      marginBottom: 4,
                    }}
                  >
                    {t('logs.pathLabel')}
                  </div>
                  <div
                    style={{
                      fontFamily: 'monospace',
                      fontSize: 13,
                      color: theme.colors.text,
                      wordBreak: 'break-all',
                      userSelect: warningTimer > 0 ? 'none' : 'text',
                      cursor: warningTimer > 0 ? 'default' : 'text',
                    }}
                  >
                    {logsPath}
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', gap: 12, marginTop: 24 }}>
                <button
                  onClick={handleConfirmViewLogs}
                  disabled={warningTimer > 0}
                  style={{
                    flex: 1,
                    background: warningTimer > 0 ? theme.colors.border : 'var(--fill-primary)',
                    color: warningTimer > 0 ? 'var(--color-on-border)' : 'var(--color-on-primary)',
                    padding: '12px',
                    border: 'none',
                    borderRadius: 6,
                    cursor: warningTimer > 0 ? 'not-allowed' : 'pointer',
                    fontWeight: 600,
                  }}
                >
                  {warningTimer > 0
                    ? `${t('logs.continue')} (${warningTimer}s)`
                    : t('logs.continue')}
                </button>
                <button
                  onClick={() => setShowLogsWarning(false)}
                  style={{
                    flex: 1,
                    background: 'var(--fill-secondary)',
                    color: 'var(--color-on-secondary)',
                    padding: '12px',
                    border: 'none',
                    borderRadius: 6,
                    cursor: 'pointer',
                    fontWeight: 600,
                  }}
                >
                  {t('logs.cancel')}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Restart Prompt Modal */}
        {showRestartPrompt && (
          <div
            style={{
              position: 'fixed',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              background: 'rgba(0, 0, 0, 0.7)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              zIndex: 1000,
            }}
          >
            <div
              style={{
                background: theme.colors.background,
                borderRadius: 12,
                padding: 24,
                maxWidth: 400,
                width: '90%',
                border: `2px solid ${theme.colors.success}`,
              }}
            >
              <h2 style={{ marginTop: 0, color: theme.colors.success }}>
                ✓ {t('update.installed')}
              </h2>
              <p style={{ lineHeight: 1.6, color: theme.colors.text }}>
                {t('update.restartMessage')}
              </p>

              <div style={{ display: 'flex', gap: 12, marginTop: 24 }}>
                <button
                  onClick={handleRestartApp}
                  style={{
                    flex: 1,
                    background: 'var(--fill-success)',
                    color: 'var(--color-on-success)',
                    padding: '12px',
                    border: 'none',
                    borderRadius: 6,
                    cursor: 'pointer',
                    fontWeight: 600,
                  }}
                >
                  {t('update.restartNow')}
                </button>
                <button
                  onClick={() => setShowRestartPrompt(false)}
                  style={{
                    flex: 1,
                    background: 'var(--fill-secondary)',
                    color: 'var(--color-on-secondary)',
                    padding: '12px',
                    border: 'none',
                    borderRadius: 6,
                    cursor: 'pointer',
                    fontWeight: 600,
                  }}
                >
                  {t('update.restartLater')}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default GeneralSettings;
