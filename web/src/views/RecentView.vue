<script setup lang="ts">
/**
 * 最近访问。
 * 记录保存在本机浏览器，不上传服务器：访问习惯属于个人隐私，
 * 换设备后自然从空列表重新积累。
 */
import { useRouter } from "vue-router";
import { Clock, X } from "@lucide/vue";
import { formatSmart } from "@/api/client";
import { usePrefs } from "@/stores/prefs";
import PageHeader from "@/components/layout/PageHeader.vue";
import Button from "@/components/ui/Button.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import FileIcon from "@/components/drive/FileIcon.vue";

const prefs = usePrefs();
const router = useRouter();

function open(id: string, kind: "file" | "folder", parent: string | null) {
  if (kind === "folder") router.push("/files/" + id);
  else
    router.push({
      path: "/files" + (parent ? "/" + parent : ""),
      query: { focus: id },
    });
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <PageHeader>
      <div class="min-w-0 flex-1">
        <h1 class="text-[14px] font-semibold">最近访问</h1>
        <p class="text-xs text-fg-muted">只记录在这台设备上的访问历史。</p>
      </div>
      <Button
        size="sm"
        variant="ghost"
        :disabled="!prefs.recent.length"
        @click="prefs.recent = []"
      >
        清空记录
      </Button>
    </PageHeader>

    <div class="min-h-0 flex-1 overflow-auto">
      <EmptyState
        v-if="!prefs.recent.length"
        :icon="Clock"
        title="还没有访问记录"
        description="打开过的文件和文件夹会出现在这里。"
      />
      <ul v-else class="divide-y divide-line">
        <li
          v-for="item in prefs.recent"
          :key="item.id"
          class="flex items-center gap-3 px-4 py-2"
        >
          <button
            type="button"
            class="flex min-w-0 flex-1 items-center gap-2 text-left"
            @click="open(item.id, item.kind, item.parent)"
          >
            <FileIcon :name="item.name" :kind="item.kind" />
            <span class="truncate text-[13px] text-fg">{{ item.name }}</span>
          </button>
          <span class="shrink-0 text-xs text-fg-subtle tabular">{{
            formatSmart(item.at / 1000)
          }}</span>
          <Button
            size="sm"
            variant="ghost"
            icon
            aria-label="移除这条记录"
            @click="
              prefs.recent = prefs.recent.filter((row) => row.id !== item.id)
            "
          >
            <X />
          </Button>
        </li>
      </ul>
    </div>
  </div>
</template>
