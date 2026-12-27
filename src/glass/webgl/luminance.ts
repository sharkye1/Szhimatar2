import { webgl } from '../config';

export type Area = { x: number; y: number; w: number; h: number };

// Integral images of luma and squared luma allow constant-time queries for
// moving/resized controls. Coordinates are centers and sizes in CSS pixels.
export function indexLuminance(image: ImageData, cssWidth: number, cssHeight: number) {
  const { data, width, height } = image;
  const stride = width + 1;
  const sum = new Float64Array(stride * (height + 1));
  const squares = new Float64Array(sum.length);
  for (let y = 1, pixel = 0; y <= height; y++) {
    let row = 0, rowSquares = 0;
    for (let x = 1; x <= width; x++, pixel += 4) {
      const l = (.2126 * data[pixel] + .7152 * data[pixel+1] + .0722 * data[pixel+2]) / 255;
      const i = y * stride + x;
      row += l;
      rowSquares += l * l;
      sum[i] = sum[i-stride] + row;
      squares[i] = squares[i-stride] + rowSquares;
    }
  }
  const sx = width / cssWidth, sy = height / cssHeight;
  return ({ x, y, w, h }: Area, themeLight: boolean, autoInk: boolean) => {
    const left = Math.max(0, Math.floor((x-w/2)*sx));
    const right = Math.min(width, Math.ceil((x+w/2)*sx));
    const top = Math.max(0, Math.floor((y-h/2)*sy));
    const bottom = Math.min(height, Math.ceil((y+h/2)*sy));
    if (right <= left || bottom <= top) return { light: themeLight, backing: 0 };
    const count = (right-left)*(bottom-top);
    const avg = (table: Float64Array) => (
      table[bottom*stride+right] - table[bottom*stride+left] -
      table[top*stride+right] + table[top*stride+left]
    ) / count;
    const mean = avg(sum);
    const contrast = Math.sqrt(Math.max(0, avg(squares) - mean*mean));
    const photo = webgl.photo;
    const light = autoInk ? mean > photo.switchAt : themeLight;
    // Work in distance from the backing colour (black or white). Include
    // bright/dark detail that could make a label disappear despite a safe mean.
    const risk = Math.min(1, (light ? 1-mean : mean) + photo.contrastWeight * contrast);
    const limit = light ? 1-photo.light : photo.dark;
    return { light, backing: risk <= limit ? 0 : 1 - limit / risk };
  };
}

// Once per new background texture, in the worker. Read only a thumbnail
// of the final crop so blur, user brightness and aspect ratio are included.
export function cacheLuminance(source: OffscreenCanvas, k: number) {
  const width = source.width / k, height = source.height / k;
  const w = Math.ceil(width / webgl.photo.cell), h = Math.ceil(height / webgl.photo.cell);
  const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D unavailable');
  ctx.drawImage(source, 0, 0, w, h);
  return indexLuminance(ctx.getImageData(0, 0, w, h), width, height);
}
