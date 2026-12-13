<script setup lang="ts">
import { computed } from "vue";
import {
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileText,
  FileVideo,
  Folder,
} from "@lucide/vue";

const props = defineProps<{
  name: string;
  kind: "file" | "folder";
  size?: number;
}>();

const extension = computed(() => {
  const dot = props.name.lastIndexOf(".");
  return dot > 0 ? props.name.slice(dot + 1).toLowerCase() : "";
});

const groups: Record<string, { icon: unknown; tone: string }> = {
  jpg: { icon: FileImage, tone: "text-success" },
  jpeg: { icon: FileImage, tone: "text-success" },
  png: { icon: FileImage, tone: "text-success" },
  gif: { icon: FileImage, tone: "text-success" },
  webp: { icon: FileImage, tone: "text-success" },
  heic: { icon: FileImage, tone: "text-success" },
  mp4: { icon: FileVideo, tone: "text-accent" },
  mov: { icon: FileVideo, tone: "text-accent" },
  mkv: { icon: FileVideo, tone: "text-accent" },
  mp3: { icon: FileAudio, tone: "text-warning" },
  wav: { icon: FileAudio, tone: "text-warning" },
  flac: { icon: FileAudio, tone: "text-warning" },
  pdf: { icon: FileText, tone: "text-danger" },
  zip: { icon: FileArchive, tone: "text-fg-subtle" },
  tar: { icon: FileArchive, tone: "text-fg-subtle" },
  gz: { icon: FileArchive, tone: "text-fg-subtle" },
  rar: { icon: FileArchive, tone: "text-fg-subtle" },
  ts: { icon: FileCode, tone: "text-fg-subtle" },
  js: { icon: FileCode, tone: "text-fg-subtle" },
  json: { icon: FileCode, tone: "text-fg-subtle" },
  go: { icon: FileCode, tone: "text-fg-subtle" },
  py: { icon: FileCode, tone: "text-fg-subtle" },
  md: { icon: FileText, tone: "text-fg-subtle" },
  txt: { icon: FileText, tone: "text-fg-subtle" },
  csv: { icon: FileText, tone: "text-fg-subtle" },
  doc: { icon: FileText, tone: "text-accent" },
  docx: { icon: FileText, tone: "text-accent" },
  xls: { icon: FileText, tone: "text-success" },
  xlsx: { icon: FileText, tone: "text-success" },
  ppt: { icon: FileText, tone: "text-warning" },
  pptx: { icon: FileText, tone: "text-warning" },
};

const entry = computed(() => groups[extension.value]);
</script>

<template>
  <Folder v-if="kind === 'folder'" class="size-4 shrink-0 text-folder" />
  <component
    :is="entry?.icon ?? File"
    v-else
    class="shrink-0"
    :class="entry?.tone ?? 'text-fg-subtle'"
    :size="size ?? 16"
  />
</template>
