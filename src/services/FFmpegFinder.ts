import {
  checkFfmpegStatus, getBinaryVersion, resolveAbsolutePath, saveFFmpegPaths,
  searchFFmpegSingle, searchFfmpegFast, searchFfmpegDeep, type FfmpegStatus,
} from '../utils/ffmpeg';
import { isWindows } from '../utils/platform';

export type SetupRequest =
  | { kind: 'startup' | 'auto' }
  | { kind: 'deep'; searchId: string }
  | { kind: 'manual'; ffmpeg: string; ffprobe?: string };

function cleanPath(path: string) {
  return path.trim().replace(/^"(.*)"$/, '$1').replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '');
}

export function siblingProbe(path: string) {
  const clean = cleanPath(path);
  const slash = Math.max(clean.lastIndexOf('/'), isWindows() ? clean.lastIndexOf('\\') : -1);
  return slash < 0 ? '' : clean.slice(0, slash + 1) + (isWindows() ? 'ffprobe.exe' : 'ffprobe');
}

async function validate(path: string, name: 'ffmpeg' | 'ffprobe') {
  const clean = cleanPath(path);
  const absolute = /^(?:[a-z]:[\\/]|\/|\\\\)/i.test(clean)
    ? clean : cleanPath((await resolveAbsolutePath(clean)).path);
  const { output, bytes } = await getBinaryVersion(absolute);
  const version = output.split(/\r?\n/)[0];
  if (!version.startsWith(name + ' version ')) throw new Error('Invalid ' + name + ': ' + absolute);
  return { path: absolute, version, bytes };
}

async function savePair(ffmpegPath: string, ffprobePath?: string): Promise<FfmpegStatus> {
  const ffmpeg = await validate(ffmpegPath, 'ffmpeg');
  let ffprobe;
  if (ffprobePath?.trim()) {
    ffprobe = await validate(ffprobePath, 'ffprobe');
  } else {
    ffprobe = await validate(siblingProbe(ffmpeg.path), 'ffprobe').catch(() => null);
    if (!ffprobe) {
      const result = await searchFFmpegSingle('ffprobe');
      if (result.found) ffprobe = await validate(result.path, 'ffprobe');
    }
  }
  if (!ffprobe) throw new Error('FFprobe: ' + siblingProbe(ffmpeg.path));
  await saveFFmpegPaths(ffmpeg.path, ffprobe.path);
  return {
    ffmpeg_bytes: ffmpeg.bytes, ffprobe_bytes: ffprobe.bytes,
    ffmpeg_found: true, ffprobe_found: true,
    ffmpeg_path: ffmpeg.path, ffprobe_path: ffprobe.path,
    ffmpeg_version: ffmpeg.version, ffprobe_version: ffprobe.version,
  };
}

// The backend owns Windows candidate ordering, NVENC testing and persistence.
// Never satisfy an explicit auto-search from cached or previously saved paths.
export async function configureFfmpeg(request: SetupRequest): Promise<FfmpegStatus> {
  if (request.kind === 'manual') return { ...await savePair(request.ffmpeg, request.ffprobe), manual: true };
  if (request.kind === 'deep') return searchFfmpegDeep(request.searchId);
  if (isWindows()) return searchFfmpegFast(request.kind === 'startup');

  const saved = await checkFfmpegStatus();
  if (request.kind === 'startup' && saved.ffmpeg_found && saved.ffprobe_found) return saved;
  const ffmpeg = await searchFFmpegSingle('ffmpeg');
  if (!ffmpeg.found) return saved;
  return savePair(ffmpeg.path).catch(() => searchFfmpegFast());
}

export function installedBuilds(status: FfmpegStatus): FfmpegStatus[] {
  const { builds = [], ...current } = status;
  const seen = new Set<string>();
  return [current, ...builds].filter(build => {
    const path = build.ffmpeg_path.replace(/\//g, '\\').toLowerCase();
    if (!build.ffmpeg_found || seen.has(path)) return false;
    seen.add(path);
    return true;
  });
}
