import { webgl } from '../../src/glass/config';
import { GLEngine, type Lens } from '../../src/glass/webgl/GLEngine';

const canvas = document.querySelector('canvas')!;
const button = document.querySelector<HTMLButtonElement>('#lens')!;
const input = (id: string) => document.querySelector<HTMLInputElement>('#'+id)!;
const slider = input('power'), enabled = input('enabled'), tilt = input('tilt');
const motion = input('motion'), spectrum = input('spectrum'), isolated = input('isolated');
const notice = document.querySelector<HTMLElement>('#notice')!;
const height = 120, radius = 48;
const config = structuredClone(webgl);
const material = config.surfaces.button;
const originalGain = material.refr;
const px = (value: number) => value.toLocaleString('ru-RU', {maximumFractionDigits:1}) + ' px';

function lens(w: number, h: number, width: number): Lens {
  return {
    kind: 'button', x: Math.floor(w/2), y: Math.floor(h/2), w: width, h: height,
    radius, rgb:[0,0,0], alpha:0, opacity:1, clip:[0,0,w,h],
  };
}

function start() {
  const gl = canvas.getContext('webgl2', {alpha:false, antialias:false, depth:false, stencil:false});
  if (!gl) throw new Error('WebGL2 недоступен');
  const engine = new GLEngine(gl, config);
  const draw = (shape: Lens, gain: number, on = true) => {
    material.refr = gain;
    engine.uploadShapes(on ? [shape] : [], false);
    engine.render(1,0,0);
  };

  // Encode the source row in all three channels. Measure actual optical
  // displacement and spectral separation without lighting or surface blur.
  const clean = {sat:1, bright:1, veil:0, glareI:0, rimI:0, contact:0, fresnel:0};
  const cleanMaterial = {blur:0, zoom:1, volume:0, tint:0};
  Object.assign(config, clean);
  Object.assign(material, cleanMaterial);
  const probe = new OffscreenCanvas(192,160);
  const ctx = probe.getContext('2d', {alpha:false})!;
  const reference = lens(probe.width, probe.height, 160);
  const top = reference.y - height/2;
  for (let y=0; y<probe.height; y++) {
    const row = y < reference.y-20 ? y-top+3 : y-reference.y+26;
    const g = Math.min(255,Math.max(0,row*5));
    ctx.fillStyle = 'rgb(' + g + ',' + g + ',' + g + ')';
    ctx.fillRect(0,y,probe.width,1);
  }
  gl.disable(gl.DITHER);
  const column = (gain: number, on: boolean) => {
    draw(reference,gain,on);
    const bytes = new Uint8Array(probe.height*4);
    gl.readPixels(reference.x,0,1,probe.height,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
    return (y: number, channel: number) => bytes[(probe.height-1-y)*4+channel];
  };
  // Synchronous readback is restricted to this standalone calibration.
  function calibrate(disp: number) {
    config.disp = disp;
    engine.setBackground(probe,1);
    const baseline = column(0,false);
    if (baseline(top+10,1) - baseline(top,1) !== 50) throw new Error('Не удалось считать контрольную текстуру');
    function measure(gain: number) {
      const values = column(gain,true);
      const delta = (y:number, c:number) => (values(y,c)-baseline(y,c))/5;
      let peak=0, split=0, center=0, outside=0;
      for (let y=0; y<=reference.y; y++) {
        if (y>=top && y<top+material.bezel) {
          peak = Math.max(peak,delta(y,1));
          split = Math.max(split,Math.abs(delta(y,2)-delta(y,0)));
        } else {
          const shift = Math.max(...[0,1,2].map(c => Math.abs(delta(y,c))));
          if (y<top) outside = Math.max(outside,shift);
          else center = Math.max(center,shift);
        }
      }
      return {gain,peak,split,center,outside};
    }
    const unit = measure(4).peak/4;
    if (unit <= 0) throw new Error('Фоновая текстура не смещается.');
    const samples = Array.from({length:31}, (_,i) => measure(i/unit));
    const production = measure(originalGain);
    console.table([production,...[0,6,12,30].map(i=>samples[i])]);
    if (samples.some((s,i) => Math.abs(s.peak-i) > 0.4 || s.center || s.outside || (!disp && s.split))) {
      throw new Error('Смещение вышло за допуск или затронуло центр и фон.');
    }
    return {samples,production};
  }
  const colour = calibrate(webgl.disp), mono = calibrate(0);
  if (colour.production.split < 1.5) throw new Error('Слишком слабое разделение красного и синего.');
  let shape: Lens, texture: OffscreenCanvas;
  let gain = originalGain, phase = 0, last = 0, frame = 0;
  let manual = false;
  const paint = () => {
    const w=texture.width, h=texture.height;
    shape.x = w/2 + (w-shape.w-24)*.47*Math.sin(phase);
    shape.y = h/2 + Math.min(45,(h-height)/2-10)*Math.sin(phase*2);
    button.style.transform = 'translate('+(shape.x-shape.w/2)+'px,'+(shape.y-height/2)+'px)';
    draw(shape,gain,enabled.checked);
  };
  function tick(now:number) {
    if (last) phase += Math.min(50,now-last)*Math.PI/4100;
    last = now;
    paint();
    frame = requestAnimationFrame(tick);
  }
  function animate() {
    cancelAnimationFrame(frame);
    last = 0;
    if (motion.checked && enabled.checked && !document.hidden) frame = requestAnimationFrame(tick);
  }
  function render() {
    const {samples,production} = spectrum.checked ? colour : mono;
    const sample = manual ? samples[slider.valueAsNumber] : production;
    gain = sample.gain;
    const active = enabled.checked ? sample : samples[0];
    button.setAttribute('aria-pressed',String(enabled.checked));
    if (!manual) slider.value = String(Math.round(production.peak));
    const output = (id:string,n:number) => document.getElementById(id)!.textContent = px(n);
    output('value',sample.peak);
    output('peak',active.peak);
    output('split',active.split);
    output('center',active.center);
    output('outside',active.outside);
    notice.textContent = !enabled.checked ? 'Исходный фон. Преломление выключено.' :
      (manual ? 'Ручное смещение' : 'Профиль кнопки приложения') +
      ' · Ширина кромки ' + px(material.bezel) + ' · Шаг сетки 10 px';
    paint();
    animate();
  }
  function setup() {
    Object.assign(config, webgl, {surfaces:config.surfaces}, isolated.checked ? clean : {});
    config.disp = spectrum.checked ? webgl.disp : 0;
    Object.assign(material,isolated.checked ? cleanMaterial : webgl.surfaces.button);
    engine.setBackground(texture,1);
    render();
  }
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const width = Math.min(344,2*Math.floor((w-64)/2));
    shape = lens(w,h,width);
    Object.assign(button.style,{width:width+'px',height:height+'px',borderRadius:radius+'px'});
    texture = new OffscreenCanvas(w,h);
    const grid = texture.getContext('2d',{alpha:false})!;
    grid.fillStyle='#091421';
    grid.fillRect(0,0,w,h);
    grid.save();
    grid.beginPath();
    grid.rect(0,h/2,w,h/2);
    grid.clip();
    grid.translate(w/2,h/2);
    if (tilt.checked) grid.rotate(Math.PI/12);
    const span = Math.ceil(Math.hypot(w,h));
    for (let i=-Math.ceil(span/10);i*10<span;i++) {
      grid.fillStyle=i%5===0 ? '#f6fbff' : '#8caac5';
      const line=4+i*10;
      grid.fillRect(line,-span,1,span*2);
      grid.fillRect(-span,line,span*2,1);
    }
    grid.restore();
    grid.textAlign='center';
    grid.font='600 34px system-ui';
    for(let i=0;i*44+38<=h/2;i++) {
      grid.fillStyle=i%2 ? '#93b6d4' : '#f6fbff';
      grid.fillText('Преломление   0123456789   Szhimatar   Преломление   0123456789',w/2,h/2-14-i*44);
    }
    setup();
  }
  button.onclick = () => {enabled.checked = !enabled.checked; render();};
  enabled.onchange = render;
  motion.checked = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  motion.onchange = animate;
  document.addEventListener('visibilitychange',animate);
  tilt.onchange = resize;
  isolated.onchange = spectrum.onchange = setup;
  slider.oninput = () => {manual = true; enabled.checked = true; render();};
  document.getElementById('reset')!.onclick = () => {
    manual = false; phase = 0; enabled.checked = spectrum.checked = true; isolated.checked = false; setup();
  };
  new ResizeObserver(resize).observe(canvas);
  resize();
}

try { start(); }
catch (error) {
  document.querySelectorAll('input,button').forEach(el => el.setAttribute('disabled',''));
  notice.textContent = String(error);
  console.error(error);
}
