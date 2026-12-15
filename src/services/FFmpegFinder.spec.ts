import { afterEach, expect, it, vi } from 'vitest';
import {
  checkFfmpegStatus, getBinaryVersion, saveFFmpegPaths,
  searchFFmpegSingle, searchFfmpegFast, searchFfmpegDeep,
} from '../utils/ffmpeg';
import { resetPlatformOverride, setPlatformOverride } from '../utils/platform';
import { configureFfmpeg, installedBuilds } from './FFmpegFinder';

vi.mock('../utils/ffmpeg');

afterEach(() => {
  resetPlatformOverride();
  vi.resetAllMocks();
});

it.each([
  ['macos', '/opt/homebrew/Cellar/ffmpeg/8.0/bin/ffmpeg', '/opt/homebrew/Cellar/ffmpeg/8.0/bin/ffprobe'],
  ['windows', 'C:/Tools/FFmpeg/bin/ffmpeg.exe', 'C:/Tools/FFmpeg/bin/ffprobe.exe'],
  ['windows', 'C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\ffmpeg\\bin\\ffprobe.exe'],
] as const)('finds ffprobe beside a new manual ffmpeg on %s', async (os, ffmpeg, ffprobe) => {
  setPlatformOverride(os);
  vi.mocked(getBinaryVersion).mockImplementation(async path => ({
    output: path === ffmpeg ? 'ffmpeg version 8.0' : path === ffprobe ? 'ffprobe version 8.0' : '',
  }));
  const result = await configureFfmpeg({ kind: 'manual', ffmpeg });
  expect(result.ffprobe_path).toBe(ffprobe);
  expect(saveFFmpegPaths).toHaveBeenCalledWith(ffmpeg, ffprobe);
  expect(searchFFmpegSingle).not.toHaveBeenCalled();
});

it('searches again even when a previous Windows setup exists', async () => {
  setPlatformOverride('windows');
  await configureFfmpeg({ kind: 'startup' });
  await configureFfmpeg({ kind: 'auto' });
  await configureFfmpeg({ kind: 'deep', searchId: 'scan' });
  expect(vi.mocked(searchFfmpegFast).mock.calls).toEqual([[true], [false]]);
  expect(searchFfmpegDeep).toHaveBeenCalledWith('scan');
  expect(checkFfmpegStatus).not.toHaveBeenCalled();
});

it('rejects a swapped or invalid binary without replacing the saved pair', async () => {
  setPlatformOverride('windows');
  vi.mocked(getBinaryVersion).mockResolvedValue({ output: 'ffmpeg version 8.0' });
  await expect(configureFfmpeg({
    kind: 'manual', ffmpeg: 'C:/ffmpeg.exe', ffprobe: 'C:/ffmpeg.exe',
  })).rejects.toThrow('ffprobe');
  expect(saveFFmpegPaths).not.toHaveBeenCalled();
});

it('prefers the sibling of a Homebrew installation during automatic setup', async () => {
  setPlatformOverride('macos');
  vi.mocked(checkFfmpegStatus).mockResolvedValue({ ffmpeg_found: false } as Awaited<ReturnType<typeof checkFfmpegStatus>>);
  vi.mocked(searchFFmpegSingle).mockResolvedValue({ found: true, path: '/opt/bin/ffmpeg', version: '8.0' });
  vi.mocked(getBinaryVersion).mockImplementation(async path => ({ output: path.split('/').pop() + ' version 8.0' }));
  await configureFfmpeg({ kind: 'startup' });
  expect(saveFFmpegPaths).toHaveBeenCalledWith('/opt/bin/ffmpeg', '/opt/bin/ffprobe');
});

it('keeps the active build first and lists distinct installs with their own sizes and NVENC results', () => {
  const active = {
    ffmpeg_found: true, ffprobe_found: true, ffmpeg_version: 'ffmpeg version 9',
    ffprobe_version: 'ffprobe version 9', ffmpeg_path: 'C:/bin/ffmpeg.exe',
    ffprobe_path: 'C:/bin/ffprobe.exe', ffmpeg_bytes: 123,
    gpu: { available: true, ffmpegReady: true, diagnostic: null },
  };
  const other = { ...active, ffmpeg_path: 'D:/ffmpeg.exe', ffmpeg_bytes: 456,
    gpu: { ...active.gpu, available: false } };
  expect(installedBuilds({ ...active, builds: [other, { ...active, ffmpeg_path: 'c:\\BIN\\ffmpeg.exe' }] }))
    .toEqual([active, other]);
});
