import { onUnmounted, ref, type Ref } from "vue";

export type Rect = { x: number; y: number; width: number; height: number };

/**
 * 鼠标框选。
 * 矩形使用滚动容器的内容坐标，虚拟化只渲染可视区也不会让选区错位；
 * 靠近边缘时自动滚动，滚动后继续按内容坐标刷新选区，框过的地方不会回退。
 */
export function useMarquee(options: {
  container: Ref<HTMLElement | null>;
  /** 只有在空白处按下才进入框选，避免与拖拽文件、点击条目冲突。 */
  isBackground: (event: PointerEvent) => boolean;
  onUpdate: (rect: Rect | null, event: PointerEvent) => void;
  onEnd: (rect: Rect | null, event: PointerEvent) => void;
}) {
  const rect = ref<Rect | null>(null);
  let origin: { x: number; y: number } | null = null;
  let last: PointerEvent | null = null;
  let frame = 0;
  let active = false;

  function contentPoint(event: PointerEvent) {
    const el = options.container.value;
    if (!el) return { x: 0, y: 0 };
    const box = el.getBoundingClientRect();
    return {
      x: event.clientX - box.left + el.scrollLeft,
      y: event.clientY - box.top + el.scrollTop,
    };
  }

  function current() {
    if (!origin || !last) return null;
    const point = contentPoint(last);
    return {
      x: Math.min(origin.x, point.x),
      y: Math.min(origin.y, point.y),
      width: Math.abs(point.x - origin.x),
      height: Math.abs(point.y - origin.y),
    };
  }

  function tick() {
    frame = 0;
    const el = options.container.value;
    if (!active || !el || !last) return;
    const box = el.getBoundingClientRect();
    const edge = 48;
    const speed = (distance: number) =>
      Math.min(28, Math.max(4, (edge - distance) * 0.6));
    let dx = 0;
    let dy = 0;
    if (last.clientY - box.top < edge) dy = -speed(last.clientY - box.top);
    else if (box.bottom - last.clientY < edge)
      dy = speed(box.bottom - last.clientY);
    if (last.clientX - box.left < edge) dx = -speed(last.clientX - box.left);
    else if (box.right - last.clientX < edge)
      dx = speed(box.right - last.clientX);
    if (dx || dy) {
      el.scrollBy(dx, dy);
      rect.value = current();
      options.onUpdate(rect.value, last);
      frame = requestAnimationFrame(tick);
    }
  }

  function onPointerDown(event: PointerEvent) {
    if (event.button !== 0 || !options.isBackground(event)) return;
    active = true;
    origin = contentPoint(event);
    last = event;
    rect.value = { ...origin, width: 0, height: 0 };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    event.preventDefault();
  }

  function onPointerMove(event: PointerEvent) {
    if (!active) return;
    last = event;
    rect.value = current();
    options.onUpdate(rect.value, event);
    if (!frame) frame = requestAnimationFrame(tick);
  }

  function onPointerUp(event: PointerEvent) {
    if (!active) return;
    active = false;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    const final = current();
    origin = null;
    last = null;
    rect.value = null;
    options.onEnd(final, event);
  }

  function attach(el: HTMLElement | null) {
    if (el) el.addEventListener("pointerdown", onPointerDown);
  }
  function detach(el: HTMLElement | null) {
    if (el) el.removeEventListener("pointerdown", onPointerDown);
  }

  onUnmounted(() => {
    if (frame) cancelAnimationFrame(frame);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    detach(options.container.value);
  });

  return { rect, attach, detach };
}
