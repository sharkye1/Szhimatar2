import { describe, expect, it } from 'vitest';
import { FFmpegCommandBuilder } from '../RenderService';
import { DEFAULT_AUDIO_SETTINGS, DEFAULT_VIDEO_SETTINGS } from '../../types';

const imagePath = "C:/media/Логотип [1] & %d.png";
// Presets saved before size and margin were added must still render.
const legacyWatermark = { enabled: true, imagePath, position: 'bottomRight', opacity: 60 } as const;

describe('Watermark rendering', () => {
  it('composites the image after video transforms with percentage defaults and alpha', () => {
    const builder = new FFmpegCommandBuilder(
      { ...DEFAULT_VIDEO_SETTINGS, rotation: '90', flip: 'horizontal', pixelFormat: 'yuv420p10le' },
      DEFAULT_AUDIO_SETTINGS,
      legacyWatermark,
    );
    const args = builder.buildArgs();
    const graph = args[args.indexOf('-filter_complex') + 1];

    expect(args.slice(0, 7)).toEqual(['-pattern_type', 'none', '-an', '-sn', '-dn', '-i', imagePath]);
    expect(args).not.toContain('-vf');
    expect(graph).toContain('transpose=1,hflip');
    expect(graph).toContain('colorchannelmixer=aa=0.6');
    expect(graph).toContain('iw*0.2');
    expect(graph).toContain("overlay=x='W-w-floor(W*0.03)':y='H-h-floor(H*0.03)':format=yuv420p10");
  });

  it('adds the watermark before generating the output GIF palette', () => {
    const builder = new FFmpegCommandBuilder(
      { ...DEFAULT_VIDEO_SETTINGS, targetFormat: 'gif', codec: 'copy' },
      DEFAULT_AUDIO_SETTINGS,
      { ...legacyWatermark, position: 'topCenter', margin: 5, size: 40 },
    );
    const args = builder.buildArgs();
    const graph = args[args.indexOf('-filter_complex') + 1];

    expect(builder.validate().valid).toBe(true);
    expect(graph).toContain("overlay=x='(W-w)/2':y='floor(H*0.05)':format=auto,split");
    expect(graph).toContain('paletteuse=');
  });

  it('only rejects stream copy when there is a visible watermark', () => {
    const video = { ...DEFAULT_VIDEO_SETTINGS, codec: 'copy' };
    const copy = new FFmpegCommandBuilder(video, DEFAULT_AUDIO_SETTINGS, legacyWatermark);
    const hidden = new FFmpegCommandBuilder(video, DEFAULT_AUDIO_SETTINGS, { ...legacyWatermark, opacity: 0 });
    const disabled = new FFmpegCommandBuilder(video, DEFAULT_AUDIO_SETTINGS, { ...legacyWatermark, enabled: false });

    expect(copy.validate().errors).toContain('Watermark not supported with codec "copy"');
    expect(hidden.validate().valid).toBe(true);
    expect(hidden.buildArgs()).not.toContain(imagePath);
    expect(disabled.buildArgs()).not.toContain(imagePath);
  });
});
