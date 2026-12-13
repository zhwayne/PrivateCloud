import {
  IconArchive,
  IconArticle,
  IconFile,
  IconFolder,
  IconImage,
  IconMusic,
  IconVideo,
} from "@douyinfe/semi-icons";
import styles from "./FileIcon.module.css";

const GROUPS: Record<string, string> = {
  jpg: "image",
  jpeg: "image",
  png: "image",
  gif: "image",
  webp: "image",
  avif: "image",
  heic: "image",
  heif: "image",
  bmp: "image",
  tif: "image",
  tiff: "image",
  svg: "image",
  raw: "image",
  dng: "image",
  mp4: "video",
  mov: "video",
  m4v: "video",
  mkv: "video",
  webm: "video",
  avi: "video",
  mp3: "audio",
  m4a: "audio",
  aac: "audio",
  flac: "audio",
  wav: "audio",
  ogg: "audio",
  pdf: "doc",
  doc: "doc",
  docx: "doc",
  xls: "doc",
  xlsx: "doc",
  ppt: "doc",
  pptx: "doc",
  txt: "doc",
  md: "doc",
  csv: "doc",
  rtf: "doc",
  zip: "archive",
  rar: "archive",
  "7z": "archive",
  tar: "archive",
  gz: "archive",
  bz2: "archive",
};

export function extensionOf(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function isPreviewableImage(name: string) {
  return ["jpg", "jpeg", "png", "gif", "webp", "avif", "bmp"].includes(
    extensionOf(name),
  );
}

export function isPreviewableVideo(name: string) {
  return ["mp4", "mov", "m4v", "webm"].includes(extensionOf(name));
}

export function isPreviewableText(name: string) {
  return [
    "txt",
    "md",
    "csv",
    "json",
    "log",
    "yml",
    "yaml",
    "toml",
    "ini",
    "conf",
    "js",
    "ts",
    "css",
    "html",
    "xml",
    "py",
    "go",
    "rs",
    "java",
    "sh",
  ].includes(extensionOf(name));
}

export function isPreviewablePdf(name: string) {
  return extensionOf(name) === "pdf";
}

export function isTimelineImportable(name: string) {
  return isPreviewableImage(name) || ["mov", "mp4", "m4v"].includes(extensionOf(name));
}

type Props = {
  name: string;
  kind: "file" | "folder";
  size?: "sm" | "md" | "lg";
};

const ICONS: Record<string, React.ReactNode> = {
  image: <IconImage />,
  video: <IconVideo />,
  audio: <IconMusic />,
  doc: <IconArticle />,
  archive: <IconArchive />,
  file: <IconFile />,
};

/** 文件类型图标按语义分组，颜色只表示类别，不影响名称的可读性。 */
export function FileIcon({ name, kind, size = "md" }: Props) {
  const group = kind === "folder" ? "folder" : (GROUPS[extensionOf(name)] ?? "file");
  return (
    <span
      className={[styles.wrapper, styles[size], styles[group]].join(" ")}
      aria-hidden
    >
      {kind === "folder" ? <IconFolder /> : ICONS[group] ?? ICONS.file}
    </span>
  );
}
