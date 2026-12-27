import React, { useState, useRef, useEffect } from 'react';
import { Trash2, Folder, Square, RefreshCw, Check, X, Clock, Copy, GripVertical } from 'lucide-react';
import { invoke } from '@tauri-apps/api/tauri';
import { DownloadQueueItem } from '../services/DownloadService';
import { useFileDragOut } from '../hooks/useFileDragOut';
import { formatDownloadTimestamp, isNetworkErrorText } from '../utils/downloadHelpers';
import { TechnicalDetailsViewer } from './TechnicalDetailsViewer';
import { parseTechnicalDetails } from '../utils/technicalDetails';
import type { Theme } from '../contexts/ThemeContext';

export interface DownloadJobItemProps {
  item: DownloadQueueItem;
  theme: Theme;
  t: (key: string) => string;
  onShowInExplorer: (filePath: string) => void;
  onRemoveJob: (jobId: string) => void;
  onStopJob?: (jobId: string) => void;
  onRetryJob?: (item: DownloadQueueItem) => void;
}

export const DownloadJobItem: React.FC<DownloadJobItemProps> = React.memo(({
  item,
  theme,
  t,
  onShowInExplorer,
  onRemoveJob,
  onStopJob,
  onRetryJob,
}) => {
  const activeColor = theme.colors.active ?? theme.colors.primary;

  const getStatusDisplay = () => {
    switch (item.status) {
      case 'downloading':
        return {
          text: t('download.status.downloading'),
          color: activeColor,
          icon: <RefreshCw size={13} strokeWidth={2} className="download-spin" />,
        };
      case 'completed':
        return {
          text: t('download.status.completed'),
          color: theme.colors.success,
          icon: <Check size={13} strokeWidth={2} />,
        };
      case 'error':
        return {
          text: t('download.status.error'),
          color: theme.colors.error,
          icon: <X size={13} strokeWidth={2} />,
        };
      case 'stopped':
        return {
          text: t('download.status.stopped'),
          color: theme.colors.warning,
          icon: <Square size={13} strokeWidth={2} />,
        };
      case 'pending':
      default:
        return {
          text: t('download.status.pending'),
          color: theme.colors.pending ?? theme.colors.textSecondary,
          icon: <Clock size={13} strokeWidth={2} />,
        };
    }
  };

  const statusDisplay = getStatusDisplay();
  const { startFileDrag } = useFileDragOut();

  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const finalPath = item.filePath || item.savePath;

  const handleCopyFile = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (copied || !finalPath) return;
    try {
      await invoke('copy_file_to_clipboard', { filePath: finalPath });
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
      }, 2000);
    } catch (err) {
      console.error('Failed to copy file:', err);
    }
  };

  const displayName = item.title
    || item.fileName
    || (item.status === 'downloading' ? t('download.downloadingMedia') : null)
    || (item.status === 'pending' ? t('download.waitingToStart') : null)
    || item.label
    || item.url;

  return (
    <div className="queue-item" style={{ borderColor: theme.colors.border }}>
      {/* Top row: Left metadata and Right action buttons */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          width: '100%',
          minHeight: '32px',
          gap: '12px',
        }}
      >
        {/* Left column: Status, Size info, Format badge, Video title */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            flex: 1,
            minWidth: 0,
            overflow: 'hidden',
          }}
        >
          {/* Drag handle for completed downloads */}
          {item.status === 'completed' && finalPath && (
            <div
              className="drag-handle-btn"
              onMouseDown={(e) => startFileDrag(finalPath, displayName || undefined, e)}
              title={t('queue.dragHandleTooltip')}
            >
              <GripVertical size={15} strokeWidth={2.4} />
            </div>
          )}

          {/* Status badge with icon */}
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '3px 8px',
              borderRadius: '4px',
              fontSize: '0.75rem',
              fontWeight: 'bold',
              background: `${statusDisplay.color}15`,
              color: statusDisplay.color,
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            <span>{statusDisplay.icon}</span>
            <span>{statusDisplay.text}</span>
          </span>

          {/* Size badge when completed */}
          {item.status === 'completed' && item.fileSize && (
            <span
              style={{
                fontSize: '0.75rem',
                color: theme.colors.success,
                fontWeight: '600',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              <span>{item.fileSize}</span>
            </span>
          )}

          {/* Format badge (e.g. MP4, MP3) */}
          <span className="queue-detail-badge"
            style={{
              background: item.status === 'completed' ? 'var(--fill-success)' : 'var(--fill-primary)',
              color: item.status === 'completed' ? 'var(--color-on-success)' : 'var(--color-on-primary)',
              padding: '2px 6px',
              borderRadius: '4px',
              fontSize: '0.7rem',
              fontWeight: 'bold',
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            {item.format.toUpperCase()}
          </span>

          {/* Video Title / Name */}
          <span
            className="item-name"
            title={item.filePath || item.url}
            style={{
              fontWeight: 500,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              minWidth: 0,
              flex: 1,
            }}
          >
            {displayName}
            {item.timeRange && <span style={{ marginLeft: 8, color: theme.colors.textSecondary }}>
              [{formatDownloadTimestamp(item.timeRange.startSeconds)}–{item.timeRange.endSeconds !== undefined
                ? formatDownloadTimestamp(item.timeRange.endSeconds) : t('download.rangeToEnd')}]
            </span>}
          </span>
        </div>

        {/* Right column: Action buttons */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            marginLeft: 'auto',
            flexShrink: 0,
          }}
        >
          {/* Speed display during downloading */}
          {item.status === 'downloading' && item.speed && (
            <span style={{ fontSize: '0.8rem', color: theme.colors.textSecondary, whiteSpace: 'nowrap' }}>
              {item.speed}
            </span>
          )}

          {/* Stop button while downloading */}
          {item.status === 'downloading' && onStopJob && (
            <button data-tone="warning"
              onClick={() => onStopJob(item.id)}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '28px',
                height: '28px',
                background: `${theme.colors.warning}15`,
                border: `1px solid ${theme.colors.warning}40`,
                borderRadius: '6px',
                color: theme.colors.warning,
                cursor: 'pointer',
                fontSize: '1rem',
                fontWeight: 'bold',
                transition: 'all 0.15s ease',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = `${theme.colors.warning}19`;
                e.currentTarget.style.borderColor = theme.colors.warning;
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = `${theme.colors.warning}15`;
                e.currentTarget.style.borderColor = `${theme.colors.warning}40`;
              }}
              title={t('download.stopDownload')}
            >
              <Square size={13} fill="currentColor" />
            </button>
          )}

          {/* Show in Explorer button for completed downloads */}
          {item.status === 'completed' && (item.filePath || item.savePath) && (
            <>
            <button data-tone="success"
              onClick={() => onShowInExplorer(item.filePath || item.savePath)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                padding: '4px 8px',
                height: '28px',
                background: `${theme.colors.success}15`,
                border: `1px solid ${theme.colors.success}40`,
                borderRadius: '6px',
                color: theme.colors.success,
                cursor: 'pointer',
                fontSize: '0.75rem',
                fontWeight: '500',
                transition: 'all 0.15s ease',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = `${theme.colors.success}19`;
                e.currentTarget.style.borderColor = theme.colors.success;
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = `${theme.colors.success}15`;
                e.currentTarget.style.borderColor = `${theme.colors.success}40`;
              }}
              title={t('queue.showInExplorer')}
            >
              <Folder size={14} strokeWidth={1.5} /> {t('queue.show')}
            </button>
            <button data-tone="success"
              onClick={handleCopyFile}
              disabled={copied}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                padding: '4px 8px',
                height: '28px',
                background: copied ? `${theme.colors.success}19` : `${theme.colors.success}15`,
                border: copied ? `1px solid ${theme.colors.success}` : `1px solid ${theme.colors.success}40`,
                borderRadius: '6px',
                color: theme.colors.success,
                cursor: copied ? 'default' : 'pointer',
                fontSize: '0.75rem',
                fontWeight: '500',
                transition: 'all 0.15s ease',
              }}
              onMouseEnter={(e) => {
                if (copied) return;
                e.currentTarget.style.background = `${theme.colors.success}19`;
                e.currentTarget.style.borderColor = theme.colors.success;
              }}
              onMouseLeave={(e) => {
                if (copied) return;
                e.currentTarget.style.background = `${theme.colors.success}15`;
                e.currentTarget.style.borderColor = `${theme.colors.success}40`;
              }}
              title={copied ? t('queue.copiedToClipboard') : t('queue.copyToClipboard')}
            >
              {copied ? <Check size={14} strokeWidth={2} /> : <Copy size={14} strokeWidth={1.5} />}
            </button>
            </>
          )}

          {/* Retry button on error */}
          {item.status === 'error' && onRetryJob && (
            <button
              onClick={() => onRetryJob(item)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                padding: '4px 8px',
                height: '28px',
                background: `${theme.colors.primary}15`,
                border: `1px solid ${theme.colors.primary}40`,
                borderRadius: '6px',
                color: theme.colors.primary,
                cursor: 'pointer',
                fontSize: '0.75rem',
                fontWeight: '500',
                transition: 'all 0.15s ease',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = `${theme.colors.primary}19`;
                e.currentTarget.style.borderColor = theme.colors.primary;
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = `${theme.colors.primary}15`;
                e.currentTarget.style.borderColor = `${theme.colors.primary}40`;
              }}
              title={t('download.retryDownload')}
            >
              <RefreshCw size={13} strokeWidth={2} />
              <span>{t('download.retry')}</span>
            </button>
          )}

          {/* Delete button */}
          {(item.status === 'pending' ||
            item.status === 'completed' ||
            item.status === 'error' ||
            item.status === 'stopped') && (
            <button data-tone="error"
              onClick={() => onRemoveJob(item.id)}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '28px',
                height: '28px',
                background: `${theme.colors.error}15`,
                border: `1px solid ${theme.colors.error}40`,
                borderRadius: '6px',
                color: theme.colors.error,
                cursor: 'pointer',
                fontSize: '1.2rem',
                fontWeight: 'bold',
                transition: 'all 0.15s ease',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = `${theme.colors.error}19`;
                e.currentTarget.style.borderColor = theme.colors.error;
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = `${theme.colors.error}15`;
                e.currentTarget.style.borderColor = `${theme.colors.error}40`;
              }}
              title={t('queue.deleteFromQueue')}
            >
              <Trash2 size={14} strokeWidth={2} />
            </button>
          )}
        </div>
      </div>

      {/* Error message */}
      {(item.error || (item.status === 'error' && item.message) || item.technicalDetails) && (() => {
        const errStr = item.error || item.message || '';
        const isNetworkErr = item.technicalDetails?.is_network_error ?? isNetworkErrorText(errStr);
        const details = item.technicalDetails || parseTechnicalDetails(errStr, item.url);
        return (
          <div
            className="item-error"
            style={{
              fontSize: '0.8rem',
              color: theme.colors.error,
              marginTop: '8px',
              padding: '8px 10px',
              background: `${theme.colors.error}12`,
              border: `1px solid ${theme.colors.error}30`,
              borderRadius: '6px',
              width: '100%',
              boxSizing: 'border-box',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
            }}
          >
            {isNetworkErr && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 600, color: theme.colors.warning }}>
                <span>⚠️</span>
                <span>{t('download.networkErrorExplanation')}</span>
              </div>
            )}
            <div style={{ fontSize: '0.76rem', opacity: 0.95, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'monospace' }}>
              {errStr.split('\n')[0] || details.status}
            </div>
            <TechnicalDetailsViewer
              details={details}
              theme={theme}
              t={t}
            />
          </div>
        );
      })()}

      {/* Progress section while downloading */}
      {item.status === 'downloading' && (
        <div className="progress-section" style={{ marginTop: '8px', width: '100%' }}>
          <div className="progress-bar" role="progressbar" aria-label={t('download.status.downloading')}
            aria-valuenow={item.progress ?? undefined}
            style={{ background: theme.colors.border, height: '8px', borderRadius: '4px' }}>
            <div
              className={item.progress === null ? 'progress-fill is-indeterminate' : 'progress-fill'}
              data-progress-tone="active"
              style={{
                width: item.progress === null ? undefined : `${item.progress}%`,
                background: activeColor,
                height: '100%',
                borderRadius: '4px',
                transition: 'width 0.3s ease',
              }}
            />
          </div>
          <div
            className="progress-details"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: '0.8rem',
              color: theme.colors.textSecondary,
              marginTop: '4px',
            }}
          >
            <span>{item.progress === null ? '—' : `${item.progress.toFixed(1)}%`}</span>
            <div style={{ display: 'flex', gap: '12px' }}>
              {item.totalSize && (
                <span style={{ fontFamily: 'monospace' }}>{item.totalSize}</span>
              )}
              <span>
                {(item.eta && item.etaForCurrentStream && t('download.currentStreamEta')) || 'ETA'}: {item.eta || '--:--'}
              </span>
              {item.speed && <span>{item.speed}</span>}
            </div>
          </div>
        </div>
      )}

      {/* Completed info subline */}
      {item.status === 'completed' && (
        <div
          className="completed-info"
          style={{
            fontSize: '0.8rem',
            color: theme.colors.success,
            marginTop: '6px',
            display: 'flex',
            gap: '8px',
            width: '100%',
            overflow: 'hidden',
          }}
        >
          <span style={{ flexShrink: 0 }}>{t('queue.completedWithSize')}</span>
          <span style={{ color: theme.colors.textSecondary, fontFamily: 'monospace', flexShrink: 0 }}>
            {(() => {
              const metaParts = [];
              if (item.fileSize) metaParts.push(item.fileSize);
              if (item.durationFormatted) metaParts.push(item.durationFormatted);
              return metaParts.length > 0 ? `(${metaParts.join(' | ')})` : '';
            })()}
          </span>
          <span
            style={{
              color: theme.colors.textSecondary,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              minWidth: 0,
              flex: 1,
            }}
            title={item.filePath || item.savePath}
          >
            • {item.filePath || item.savePath}
          </span>
        </div>
      )}
    </div>
  );
}, (prevProps, nextProps) => {
  if (prevProps.item !== nextProps.item) return false;
  if (prevProps.item.status !== nextProps.item.status) return false;
  if (prevProps.item.progress !== nextProps.item.progress) return false;
  if (prevProps.item.filePath !== nextProps.item.filePath) return false;
  if (prevProps.item.fileSize !== nextProps.item.fileSize) return false;
  if (prevProps.item.error !== nextProps.item.error) return false;
  if (prevProps.item.title !== nextProps.item.title) return false;
  if (prevProps.theme !== nextProps.theme) return false;
  return true;
});

DownloadJobItem.displayName = 'DownloadJobItem';
export default DownloadJobItem;
