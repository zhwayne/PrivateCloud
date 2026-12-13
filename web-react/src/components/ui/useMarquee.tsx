import { useEffect, useState, type RefObject } from "react";
import styles from "./Marquee.module.css";

export type MarqueeRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

type Options = {
  containerRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  onSelect: (ids: string[], additive: boolean) => void;
};

const EDGE = 48;
const SPEED = 16;

/**
 * 拖拽框选。
 * 只在空白处按下，避免与打开、拖拽移动和滚动冲突；框选期间在容器边缘自动滚动。
 * 命中的元素需带 data-selectable-id，当前只遍历已渲染节点，因此与虚拟化兼容。
 */
export function useMarquee({ containerRef, enabled, onSelect }: Options) {
  const [rect, setRect] = useState<MarqueeRect | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !enabled) return;

    let start: { x: number; y: number; additive: boolean } | null = null;
    let active = false;
    let ids = new Set<string>();
    let frame = 0;
    let last: { x: number; y: number } | null = null;

    const hitTest = () => {
      if (!start || !last) return;
      const box = {
        left: Math.min(start.x, last.x),
        right: Math.max(start.x, last.x),
        top: Math.min(start.y, last.y),
        bottom: Math.max(start.y, last.y),
      };
      setRect({
        left: box.left,
        top: box.top,
        width: box.right - box.left,
        height: box.bottom - box.top,
      });
      const found = new Set<string>();
      for (const element of container.querySelectorAll<HTMLElement>(
        "[data-selectable-id]",
      )) {
        const bounds = element.getBoundingClientRect();
        if (
          bounds.right > box.left &&
          bounds.left < box.right &&
          bounds.bottom > box.top &&
          bounds.top < box.bottom
        ) {
          const id = element.dataset.selectableId;
          if (id) found.add(id);
        }
      }
      ids = found;
    };

    const autoScroll = () => {
      if (!active || !last) return;
      const bounds = container.getBoundingClientRect();
      if (last.y < bounds.top + EDGE) container.scrollTop -= SPEED;
      else if (last.y > bounds.bottom - EDGE) container.scrollTop += SPEED;
      hitTest();
      frame = requestAnimationFrame(autoScroll);
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!start) return;
      last = { x: event.clientX, y: event.clientY };
      if (!active) {
        if (
          Math.abs(event.clientX - start.x) < 5 &&
          Math.abs(event.clientY - start.y) < 5
        ) {
          return;
        }
        active = true;
        frame = requestAnimationFrame(autoScroll);
      }
      event.preventDefault();
      hitTest();
    };

    const finish = () => {
      window.removeEventListener("pointermove", onPointerMove);
      cancelAnimationFrame(frame);
      if (active && start) {
        // 框选结束后吞掉一次点击，避免误打开第一个元素。
        const swallow = (event: MouseEvent) => {
          event.preventDefault();
          event.stopPropagation();
        };
        window.addEventListener("click", swallow, { capture: true, once: true });
        window.setTimeout(
          () => window.removeEventListener("click", swallow, { capture: true }),
          300,
        );
        onSelect([...ids], start.additive);
      }
      start = null;
      last = null;
      active = false;
      ids = new Set();
      setRect(null);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement;
      if (
        target.closest(
          "[data-selectable-id], button, a, input, textarea, select, header, [role='option'], [role='button']",
        )
      )
        return;
      start = {
        x: event.clientX,
        y: event.clientY,
        additive: event.metaKey || event.ctrlKey || event.shiftKey,
      };
      last = { x: event.clientX, y: event.clientY };
      active = false;
      ids = new Set();
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", finish, { once: true });
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && start) {
        window.removeEventListener("pointermove", onPointerMove);
        cancelAnimationFrame(frame);
        start = null;
        last = null;
        active = false;
        ids = new Set();
        setRect(null);
      }
    };

    container.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      container.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("keydown", onKeyDown);
      cancelAnimationFrame(frame);
    };
  }, [containerRef, enabled, onSelect]);

  return rect;
}

export function MarqueeOverlay({ rect }: { rect: MarqueeRect | null }) {
  if (!rect) return null;
  return (
    <div
      className={styles.rect}
      style={{
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      }}
      aria-hidden
    />
  );
}
