import { useId, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { open } from '@tauri-apps/api/dialog';
import { convertFileSrc } from '@tauri-apps/api/tauri';
import { AlertCircle, Image, ImagePlus, RotateCcw, Trash2 } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { DEFAULT_WATERMARK_SETTINGS, WATERMARK_POSITIONS } from '../types';
import type { WatermarkSettings } from '../types';
import { normalizeWatermark, WATERMARK_RANGES } from '../utils/watermark';
import './WatermarkEditor.css';

const imageExtensions = ['png', 'jpg', 'jpeg', 'gif', 'bmp'];
const fields = ['size', 'opacity', 'margin'] as const;

interface WatermarkEditorProps {
  settings: WatermarkSettings;
  setSettings: Dispatch<SetStateAction<WatermarkSettings>>;
  copyVideo: boolean;
  onChooseH264: () => void;
}

export default function WatermarkEditor({ settings, setSettings, copyVideo, onChooseH264 }: WatermarkEditorProps) {
  const { t } = useLanguage();
  const id = useId();
  const [dialogError, setDialogError] = useState(false);
  const [failedImage, setFailedImage] = useState('');
  const { enabled, imagePath, position, ...values } = normalizeWatermark(settings);
  const fileName = imagePath.split(/[\\/]/).pop();
  const imageFailed = Boolean(imagePath && failedImage === imagePath);
  const toggleDisabled = !imagePath && !enabled;
  const showCopyWarning = copyVideo && enabled && Boolean(imagePath) && values.opacity > 0;

  const selectImage = async () => {
    setDialogError(false);
    try {
      const path = await open({
        multiple: false,
        filters: [{ name: t('watermark.imageFilter'), extensions: imageExtensions }],
      });
      if (typeof path === 'string') {
        setFailedImage('');
        setSettings(previous => ({ ...previous, enabled: true, imagePath: path }));
      }
    } catch (error) {
      console.error('[Watermark] Could not open image picker:', error);
      setDialogError(true);
    }
  };

  const removeImage = () => {
    setDialogError(false);
    setFailedImage('');
    setSettings(previous => ({ ...previous, enabled: false, imagePath: '' }));
  };

  const resetLayout = () => {
    setSettings(previous => ({
      ...DEFAULT_WATERMARK_SETTINGS,
      enabled: previous.enabled,
      imagePath: previous.imagePath,
    }));
  };

  return (
    <section className="watermark-editor" aria-labelledby={id + '-title'}>
      <header className="watermark-editor-heading">
        <h2 id={id + '-title'}><Image size={18} aria-hidden="true" />{t('watermark.title')}</h2>
        <label className="watermark-toggle" data-disabled={toggleDisabled || undefined}>
          <input
            type="checkbox"
            role="switch"
            checked={enabled}
            disabled={toggleDisabled}
            onChange={event => {
              const checked = event.currentTarget.checked;
              setSettings(previous => ({ ...previous, enabled: checked }));
            }}
          />
          {t('watermark.overlay')}
        </label>
      </header>

      <div className="watermark-file">
        <div className={'watermark-thumbnail' + (imagePath && !imageFailed ? ' has-image' : '')} aria-hidden="true">
          {(!imagePath || imageFailed) && <Image size={20} />}
          {imagePath && (
            <img
              key={imagePath}
              hidden={imageFailed}
              src={convertFileSrc(imagePath)}
              alt=""
              onError={() => setFailedImage(imagePath)}
            />
          )}
        </div>
        <div className="watermark-file-details">
          <strong title={imagePath || undefined}>{fileName || t('watermark.noImage')}</strong>
          {!imagePath && <span>PNG, JPG, GIF, BMP</span>}
          {imagePath && /\.gif$/i.test(imagePath) && <span>{t('watermark.gifFrame')}</span>}
        </div>
        <div className="watermark-file-actions">
          <button type="button" className="watermark-button choose" onClick={selectImage}>
            <ImagePlus size={16} aria-hidden="true" />
            {t(imagePath ? 'watermark.replaceImage' : 'watermark.chooseImage')}
          </button>
          {imagePath && (
            <button type="button" className="watermark-button" onClick={removeImage}
              aria-label={t('watermark.removeImage')} title={t('watermark.removeImage')}>
              <Trash2 size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {(dialogError || imageFailed) && (
        <div className="watermark-notice" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          {t(dialogError ? 'watermark.pickerError' : 'watermark.imageError')}
        </div>
      )}
      {showCopyWarning && (
        <div className="watermark-notice">
          <AlertCircle size={16} aria-hidden="true" />
          <div>
            <p>{t('watermark.copyWarning')}</p>
            <button type="button" className="watermark-button" onClick={onChooseH264}>
              {t('watermark.useH264')}
            </button>
          </div>
        </div>
      )}

      {imagePath && (
        <div className="watermark-controls">
          <fieldset className="watermark-position">
            <legend>{t('watermark.position')}</legend>
            <div className="watermark-position-grid">
              {WATERMARK_POSITIONS.map(value => {
                const label = t('watermark.positions.' + value);
                return (
                  <label key={value} title={label}>
                    <input type="radio" name={id + '-position'} aria-label={label}
                      checked={position === value}
                      onChange={() => setSettings(previous => ({ ...previous, position: value }))}
                    />
                    <span aria-hidden="true" />
                  </label>
                );
              })}
            </div>
          </fieldset>
          <div className="watermark-sliders">
            {fields.map(field => (
              <div key={field} className="watermark-slider">
                <label htmlFor={id + '-' + field}>{t('watermark.' + field)}</label>
                <output htmlFor={id + '-' + field}>{values[field]}%</output>
                <input
                  type="range"
                  id={id + '-' + field}
                  min={WATERMARK_RANGES[field][0]}
                  max={WATERMARK_RANGES[field][1]}
                  value={values[field]}
                  aria-valuetext={values[field] + '%'}
                  onChange={event => {
                    const value = Number(event.currentTarget.value);
                    setSettings(previous => ({ ...previous, [field]: value }));
                  }}
                />
              </div>
            ))}
          </div>
          <button type="button" className="watermark-button watermark-reset" onClick={resetLayout}>
            <RotateCcw size={14} aria-hidden="true" />{t('buttons.reset')}
          </button>
        </div>
      )}
    </section>
  );
}
