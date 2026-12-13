import { useEffect } from "react";

const BRAND = "PrivateCloud";

/** 每个顶层页面维护可读标题，便于标签页、历史和读屏区分。 */
export function useDocumentTitle(title: string) {
  useEffect(() => {
    document.title = `${title} · ${BRAND}`;
  }, [title]);
}
