import { useEffect, useState } from "react";
import { IconImage } from "@douyinfe/semi-icons";
import { assetPreviewUrl } from "@/api/photos";
import styles from "./AssetThumb.module.css";

type Props = {
  assetId: string;
  size?: 320 | 640;
  alt?: string;
  className?: string;
  lazy?: boolean;
};

/**
 * 照片缩略图。
 * 预览首次请求可能返回 202（服务端仍在生成），用带重试参数的图片地址短暂重试，
 * 生成失败后才显示降级图标，不能把“生成中”直接当成损坏。
 */
export function AssetThumb({
  assetId,
  size = 640,
  alt = "",
  className,
  lazy = true,
}: Props) {
  const [attempt, setAttempt] = useState(0);
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setAttempt(0);
    setBroken(false);
  }, [assetId]);

  useEffect(() => {
    if (!broken || attempt >= 3) return;
    const timer = setTimeout(() => {
      setBroken(false);
      setAttempt((current) => current + 1);
    }, 1200 * (attempt + 1));
    return () => clearTimeout(timer);
  }, [broken, attempt]);

  if (broken) {
    // 生成中的预览不显示损坏图标，先用同尺寸占位，重试成功后再替换。
    return (
      <span className={[styles.fallback, className].filter(Boolean).join(" ")}>
        {attempt >= 3 ? <IconImage /> : null}
      </span>
    );
  }

  return (
    <img
      className={className}
      src={
        assetPreviewUrl(assetId, size) + (attempt > 0 ? `&retry=${attempt}` : "")
      }
      alt={alt}
      loading={lazy ? "lazy" : "eager"}
      decoding="async"
      draggable={false}
      onError={() => setBroken(true)}
    />
  );
}
