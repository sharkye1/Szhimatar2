import { DEFAULT_WATERMARK_SETTINGS, WATERMARK_POSITIONS } from '../types';
import type { WatermarkSettings } from '../types';

export const WATERMARK_RANGES = {
  opacity: [0, 100],
  size: [1, 75],
  margin: [0, 12],
} as const;

export function normalizeWatermark(settings?: WatermarkSettings): Required<WatermarkSettings> {
  const defaults = DEFAULT_WATERMARK_SETTINGS;
  if (!settings) return defaults;

  const clamp = (key: keyof typeof WATERMARK_RANGES) => {
    const [min, max] = WATERMARK_RANGES[key];
    const value = settings[key];
    return typeof value === 'number' && Number.isFinite(value)
      ? Math.min(max, Math.max(min, Math.round(value)))
      : defaults[key];
  };

  return {
    enabled: settings.enabled === true,
    imagePath: typeof settings.imagePath === 'string' ? settings.imagePath : defaults.imagePath,
    position: WATERMARK_POSITIONS.includes(settings.position) ? settings.position : defaults.position,
    opacity: clamp('opacity'),
    size: clamp('size'),
    margin: clamp('margin'),
  };
}

export function watermarkInputArgs(path: string): string[] {
  // Disable image2's sequence expansion for literal filenames containing %d.
  const imageOptions = /\.gif$/i.test(path) ? ['-ignore_loop', '1'] : ['-pattern_type', 'none'];
  return [...imageOptions, '-an', '-sn', '-dn', '-i', path];
}

export function buildWatermarkGraph(
  filters: string[],
  settings: Required<WatermarkSettings>,
  format: 'auto' | 'yuv420' | 'yuv420p10' = 'auto',
): string {
  const size = settings.size / 100;
  const margin = settings.margin / 100;
  const position = WATERMARK_POSITIONS.indexOf(settings.position);
  const x = [`floor(W*${margin})`, '(W-w)/2', `W-w-floor(W*${margin})`][position % 3];
  const y = [`floor(H*${margin})`, '(H-h)/2', `H-h-floor(H*${margin})`][Math.floor(position / 3)];
  const width = `max(1,floor(min(iw*${size},(ih-2*floor(ih*${margin}))*mdar/sar)))`;
  const height = 'max(1,floor(ow*sar/mdar))';

  // scale2ref uses the processed video's dimensions and pixel aspect ratio as its reference.
  return [
    `[0:V:0]${filters.join(',') || 'null'}[wm_base]`,
    `[1:v:0]trim=end_frame=1,setpts=PTS-STARTPTS,format=rgba,colorchannelmixer=aa=${settings.opacity / 100}[wm_source]`,
    `[wm_source][wm_base]scale2ref=w='${width}':h='${height}'[wm_logo][wm_video]`,
    `[wm_video][wm_logo]overlay=x='${x}':y='${y}':format=${format}`,
  ].join(';');
}
