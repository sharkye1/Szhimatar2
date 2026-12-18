import React, { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { SettingsProvider, useSettings } from '../../src/contexts/SettingsContext';
import { ThemeProvider, useTheme } from '../../src/contexts/ThemeContext';
import * as generator from '../../src/utils/proceduralTheme';

const ipc = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/tauri', () => ({ invoke: ipc }));
vi.mock('../../src/services/RenderService', () => ({
  default: { setGpuAvailability: vi.fn(), setRenderMode: vi.fn() },
}));
vi.mock('../../src/services/FFmpegFinder', () => ({
  configureFfmpeg: async () => ({ gpu: { available: false } }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('generates exactly once after loading settings in StrictMode and only again on request', async () => {
  // A null-rendering probe only needs the React root and CSS variable sink.
  const events = { addEventListener() {}, removeEventListener() {} };
  const doc = {
    ...events, nodeType: 9, querySelector: () => null,
    documentElement: { dataset: {}, toggleAttribute() {}, style: { setProperty() {} } },
  };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', { ...events, HTMLIFrameElement: class {} });
  const container = { ...events, ownerDocument: doc, nodeType: 1, tagName: 'DIV' };
  const root = createRoot(container as unknown as HTMLElement);
  let ready!: (value: object) => void;
  const startup = new Promise(resolve => { ready = resolve; });
  ipc.mockImplementation(cmd => cmd === 'load_settings' ? startup : Promise.resolve());
  const generate = vi.spyOn(generator, 'generateTheme');
  let context!: ReturnType<typeof useTheme>;
  let settings!: ReturnType<typeof useSettings>;
  function Probe() {
    context = useTheme();
    settings = useSettings();
    return null;
  }
  const render = () => root.render(
    <StrictMode><SettingsProvider><ThemeProvider><Probe /></ThemeProvider></SettingsProvider></StrictMode>
  );
  try {
    await act(render);
    expect(generate).not.toHaveBeenCalled();
    await act(() => ready({ theme: 'procedural', modified_theme: true }));
    expect(generate).toHaveBeenCalledTimes(1);
    expect(context.modifiedTheme).toBe(true);
    const first = context.theme;
    expect(first).toBe(settings.settings.sessionTheme);
    await act(render);
    await act(() => settings.updateSettings({ language: 'en', ecoMode: true }, true));
    expect(context.theme).toBe(first);
    await act(() => context.setModifiedTheme(true));
    expect(context.theme).toBe(first);
    await act(() => context.setModifiedTheme(false));
    expect(ipc.mock.calls.at(-1)?.[1].settings.modifiedTheme).toBe(false);
    expect(context.theme).toBe(first);
    expect(generate).toHaveBeenCalledTimes(1);
    await act(() => context.regenerate(41));
    expect(generate).toHaveBeenCalledTimes(2);
    expect(context.theme.isLight).toBe(true);
    expect(ipc.mock.calls.at(-1)?.[1].settings).not.toHaveProperty('sessionTheme');
    await act(() => context.setRandomTheme(true));
    expect(context.randomTheme).toBe(true);
    expect(context.themeName).not.toBe('procedural');
    await act(() => context.setTheme('rosea'));
    expect(context.randomTheme).toBe(false);
    expect(context.themeName).toBe('rosea');
    expect(generate).toHaveBeenCalledTimes(2);
  } finally {
    await act(() => root.unmount());
  }
});
