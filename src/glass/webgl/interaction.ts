import { finish, webgl } from '../config';
import type { PointerState } from './GLEngine';

// Pointer events only change targets. No layout reads or instance-buffer
// uploads are needed while the reflection follows the pointer.
export class LensInteraction {
  private hovered: HTMLElement | null = null;
  private pressed: HTMLElement | null = null;
  private target = 0;
  private targetX = 0;
  private targetY = 0;
  private lastTime = 0;
  private released = Infinity;
  private state: PointerState = {amount:0, x:0, y:0, pressure:0, downX:0, downY:0};
  moving = false;

  hover(button: HTMLElement | null, x: number, y: number) {
    if (!button && !this.target) return false;
    if (button && button !== this.hovered) {
      this.hovered = button;
      this.state.amount = 0;
      this.state.x = x;
      this.state.y = y;
    }
    this.target = button ? 1 : 0;
    if (button) { this.targetX = x; this.targetY = y; }
    return true;
  }

  press(button: HTMLElement, x: number, y: number) {
    this.pressed = button;
    this.state.downX = x;
    this.state.downY = y;
    this.released = Infinity;
  }

  release(now: number) {
    if (!this.pressed || this.released !== Infinity) return false;
    this.released = now;
    return true;
  }

  reset() {
    this.hovered = this.pressed = null;
    this.target = this.state.amount = this.state.pressure = 0;
    this.moving = false;
  }

  sample(now: number, indices: Map<HTMLElement, number>) {
    const s = this.state;
    this.moving = false;
    if (!this.hovered && !this.pressed) return;
    const dt = Math.min(32, Math.max(0, now - this.lastTime));
    this.lastTime = now;
    if (this.hovered) {
      const follow = 1 - Math.exp(-dt / webgl.hoverFollowMs);
      s.x += (this.targetX - s.x) * follow;
      s.y += (this.targetY - s.y) * follow;
      s.amount += (this.target - s.amount) * (1 - Math.exp(-dt / webgl.hoverFadeMs));
      if (Math.abs(s.amount - this.target) < .005) s.amount = this.target;
      if (!s.amount && !this.target) this.hovered = null;
      this.moving = s.amount !== this.target ||
        Math.abs(s.x - this.targetX) + Math.abs(s.y - this.targetY) > .2;
    }
    if (this.pressed) {
      const elapsed = Math.max(0, (now - this.released) / 1000);
      if (elapsed >= finish.response * 1.6) {
        this.pressed = null;
        s.pressure = 0;
      } else {
        s.pressure = Math.cos(elapsed * 2*Math.PI / finish.response) * Math.exp(-elapsed*finish.damping*16);
        if (this.released !== Infinity) this.moving = true;
      }
    }
    s.hover = this.hovered ? indices.get(this.hovered) : undefined;
    s.pressed = this.pressed ? indices.get(this.pressed) : undefined;
    return s;
  }
}
