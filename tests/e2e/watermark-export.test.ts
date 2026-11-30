import { execFileSync } from 'node:child_process';
import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { FFmpegCommandBuilder } from '../../src/services/RenderService';
import { DEFAULT_AUDIO_SETTINGS, DEFAULT_GIF_SETTINGS, DEFAULT_VIDEO_SETTINGS } from '../../src/types';

it.skipIf(process.env.SZHIMATAR_FFMPEG_SMOKE !== '1')('exports MP4 and GIF with a visible watermark', () => {
  const directory = mkdtempSync(join(tmpdir(), 'szhimatar-watermark-'));
  const ffmpeg = (...args: string[]) => execFileSync('ffmpeg', [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args,
  ], { timeout: 15_000 });

  try {
    const source = join(directory, 'source.mkv');
    const png = join(directory, 'logo.png');
    const logo = join(directory, 'Логотип [1] & %d.png');
    ffmpeg('-f', 'lavfi', '-i', 'color=black:s=96x64:r=10:d=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'ffv1', '-c:a', 'pcm_s16le', source);
    ffmpeg('-f', 'lavfi', '-i', 'color=white:s=24x12', '-frames:v', '1', '-update', '1', png);
    renameSync(png, logo);

    for (const targetFormat of ['video', 'gif'] as const) {
      const output = join(directory, targetFormat === 'gif' ? 'output.gif' : 'output.mp4');
      const builder = new FFmpegCommandBuilder({
        ...DEFAULT_VIDEO_SETTINGS,
        targetFormat,
        hwaccel: 'disabled',
        resolution: 'original',
        fps: '10',
        pixelFormat: 'yuv420p10le',
        gifSettings: { ...DEFAULT_GIF_SETTINGS, width: 'original' },
      }, DEFAULT_AUDIO_SETTINGS, {
        enabled: true, imagePath: logo, size: 25, position: 'bottomRight', opacity: 60,
      }, false, output);

      expect(builder.validate().valid).toBe(true);
      ffmpeg('-ss', '0.2', '-t', '0.6', '-i', source, ...builder.buildArgs(), output);
      const pixels = ffmpeg('-ss', '0.2', '-i', output, '-frames:v', '1',
        '-pix_fmt', 'rgb24', '-threads', '1', '-f', 'rawvideo', 'pipe:1');
      const logoPixel = pixels[3 * (56 * 96 + 80)];
      expect(pixels.length).toBe(96 * 64 * 3);
      expect(logoPixel).toBeGreaterThan(100);
      expect(logoPixel).toBeLessThan(200);
      expect(pixels[0]).toBeLessThan(16);

      if (targetFormat === 'video') {
        const audio = ffmpeg('-i', output, '-map', '0:a:0', '-f', 's16le', 'pipe:1');
        expect(audio.length).toBeGreaterThan(0);
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);
