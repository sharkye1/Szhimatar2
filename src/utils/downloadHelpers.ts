export const normalizeInputUrl = (raw: string): string => {
  const trimmed = raw.trim();
  const prefix = trimmed.match(/^https?:\/\//i)?.[0];
  if (prefix) {
    // Keep nested URLs in signed links and embed parameters.
    const address = trimmed.slice(prefix.length);
    for (const match of address.matchAll(/https?:\/\//gi)) {
      const first = address.slice(0, match.index);
      if (first === address.slice(match.index + match[0].length)) return prefix + first;
    }
    return trimmed;
  }
  const withScheme = `https://${trimmed}`;
  if (!trimmed.includes('://') && /^[^\s/?#@]+\.[^\s/?#@]+(?:[/?#]|$)/u.test(trimmed) && isValidMediaUrl(withScheme)) {
    return withScheme;
  }
  return trimmed;
};

export const isValidMediaUrl = (url: string): boolean => {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed) || /\s/.test(trimmed)) return false;
  try {
    return new URL(trimmed).hostname.length > 0;
  } catch {
    return false;
  }
};

export const isNetworkErrorText = (errStr: string): boolean => {
  if (!errStr) return false;
  return /timed out|timeout|timedout|getaddrinfo|urlopen error|connection refused|connection reset|network is unreachable|network is down|no route to host|temporary failure in name resolution|nodename nor servname|name or service not known|remote end closed|remotedisconnected|certificate verify failed|ssl error|tls error|http error 403|http error 429|winerror 10060|winerror 10054|winerror 10051|errno 60|errno 8|блокировк|таймаут|сбой сети/i.test(
    errStr
  );
};

export const formatDownloadBytes = (bytes?: number | null): string => {
  if (!bytes || bytes <= 0) {
    return '';
  }

  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
};

export const formatDownloadHeight = (height?: number | null): string => {
  if (!height) {
    return 'Best';
  }
  return `${height}p`;
};

export const formatDownloadOptionLabel = (item: {
  label: string;
  height?: number | null;
  filesize?: number | null;
}): string => {
  const parts: string[] = [item.label];
  if (item.height && !item.label.toLowerCase().includes(`${item.height}p`)) {
    parts.push(formatDownloadHeight(item.height));
  }
  if (item.filesize && item.filesize > 0) {
    const sizeStr = formatDownloadBytes(item.filesize);
    if (sizeStr) {
      parts.push(sizeStr);
    }
  }
  return parts.join(' • ');
};

export const normalizeProxyUrl = (raw: string): string => {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('socks5://') ||
    lower.startsWith('socks5h://') ||
    lower.startsWith('socks4://')
  ) {
    return trimmed;
  }
  return `http://${trimmed}`;
};

export interface DownloadTimeRange {
  startSeconds: number;
  endSeconds?: number;
}

// Accept seconds, MM:SS or HH:MM:SS, with optional fractional seconds.
export function parseDownloadTimestamp(raw: string): number | null {
  const value = raw.trim();
  if (!/^\d+(?::\d{1,2}){0,2}(?:\.\d{1,3})?$/.test(value)) return null;
  const parts = value.split(':').map(Number);
  if (parts.slice(1).some(part => part >= 60)) return null;
  const seconds = parts.reduce((total, part) => total * 60 + part, 0);
  return Number.isFinite(seconds) && seconds <= Number.MAX_SAFE_INTEGER ? seconds : null;
}

export function parseDownloadTimeRange(start: string, end: string): DownloadTimeRange | null {
  const startSeconds = start.trim() ? parseDownloadTimestamp(start) : 0;
  const endSeconds = end.trim() ? parseDownloadTimestamp(end) : undefined;
  if (startSeconds === null || endSeconds === null ||
      (endSeconds !== undefined && endSeconds <= startSeconds) ||
      (startSeconds === 0 && endSeconds === undefined)) return null;
  return { startSeconds, ...(endSeconds !== undefined ? { endSeconds } : {}) };
}

export function formatDownloadTimestamp(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const [whole, fraction] = (seconds % 60).toFixed(3).split('.');
  const rest = whole.padStart(2, '0') + (Number(fraction) ? `.${fraction.replace(/0+$/, '')}` : '');
  return `${hours ? `${hours}:` : ''}${String(minutes).padStart(2, '0')}:${rest}`;
}
