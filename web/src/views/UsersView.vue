<script setup lang="ts">
/** 用户管理（仅管理员）。每个账号有独立的文件和相册，停用账号会保留数据。 */
import { computed, ref } from "vue";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { KeyRound, ShieldCheck, UserPlus, UserRound } from "@lucide/vue";
import { createUser, listUsers, patchUser } from "@/api/accounts";
import type { UserRow } from "@/api/types";
import { ApiError, describe } from "@/api/client";
import { toast } from "@/lib/toast";
import { useSession } from "@/stores/session";
import PageHeader from "@/components/layout/PageHeader.vue";
import Button from "@/components/ui/Button.vue";
import Dialog from "@/components/ui/Dialog.vue";
import Input from "@/components/ui/Input.vue";
import Badge from "@/components/ui/Badge.vue";
import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import EmptyState from "@/components/ui/EmptyState.vue";

const session = useSession();
const cache = useQueryClient();

const users = useQuery({
  queryKey: ["users"],
  queryFn: listUsers,
  enabled: session.isAdmin,
});

const mode = ref<"" | "create" | "reset">("");
const target = ref<UserRow | null>(null);
const name = ref("");
const password = ref("");
const repeat = ref("");
const error = ref("");
const busy = ref(false);
const toggling = ref<UserRow | null>(null);

const rows = computed(() => users.data.value?.items ?? []);

function openDialog(next: "create" | "reset", user?: UserRow) {
  mode.value = next;
  target.value = user ?? null;
  name.value = "";
  password.value = "";
  repeat.value = "";
  error.value = "";
}

async function submit() {
  const message =
    password.value !== repeat.value
      ? "两次密码不一致"
      : [...password.value].length < 12 || !password.value.trim()
        ? "密码至少 12 个字符，不能全为空格"
        : mode.value === "create" && !name.value.trim()
          ? "请输入用户名"
          : "";
  if (message) {
    error.value = message;
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    if (mode.value === "create") {
      await createUser(name.value.trim(), password.value);
      toast.success("已添加用户");
    } else if (target.value) {
      await patchUser(target.value.id, { password: password.value });
      toast.success("已重置密码");
    }
    mode.value = "";
    await cache.invalidateQueries({ queryKey: ["users"] });
  } catch (e) {
    error.value =
      e instanceof ApiError && e.status === 409
        ? "用户名已存在，请换一个"
        : describe(e);
  } finally {
    busy.value = false;
  }
}

async function toggle() {
  const user = toggling.value;
  toggling.value = null;
  if (!user) return;
  try {
    await patchUser(user.id, { enabled: !user.enabled });
    await cache.invalidateQueries({ queryKey: ["users"] });
    toast.success(user.enabled ? "已停用账号" : "已启用账号");
  } catch (e) {
    toast.error(describe(e));
  }
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <PageHeader>
      <div class="min-w-0 flex-1">
        <h1 class="text-[14px] font-semibold">用户管理</h1>
        <p class="text-xs text-fg-muted">
          每个账号有独立的文件和相册；停用账号会保留数据。
        </p>
      </div>
      <Button variant="primary" size="sm" @click="openDialog('create')">
        <UserPlus />添加用户
      </Button>
    </PageHeader>

    <div class="min-h-0 flex-1 overflow-auto">
      <p v-if="!session.isAdmin" class="p-6 text-xs text-danger" role="alert">
        仅管理员可以管理用户。
      </p>
      <p
        v-else-if="users.isError.value"
        class="p-6 text-xs text-danger"
        role="alert"
      >
        {{ describe(users.error.value) }}
      </p>
      <EmptyState
        v-else-if="!rows.length && !users.isPending.value"
        :icon="UserRound"
        title="还没有其他用户"
        description="添加账号后，对方可以用自己的用户名和密码登录。"
      />
      <ul v-else class="divide-y divide-line">
        <li
          v-for="user in rows"
          :key="user.id"
          class="flex items-center gap-3 px-4 py-3"
        >
          <div
            class="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent"
          >
            <ShieldCheck v-if="user.role === 'admin'" class="size-4" />
            <UserRound v-else class="size-4" />
          </div>
          <div class="min-w-0 flex-1">
            <p class="truncate text-[13px] font-medium">{{ user.username }}</p>
            <p class="text-xs text-fg-muted">
              {{ user.role === "admin" ? "管理员" : "普通用户" }}
            </p>
          </div>
          <Badge :tone="user.enabled ? 'success' : 'neutral'">
            {{ user.enabled ? "正常" : "已停用" }}
          </Badge>
          <template v-if="user.role !== 'admin'">
            <Button
              size="sm"
              variant="ghost"
              @click="openDialog('reset', user)"
            >
              <KeyRound />重置密码
            </Button>
            <Button
              size="sm"
              :variant="user.enabled ? 'danger-ghost' : 'secondary'"
              @click="toggling = user"
            >
              {{ user.enabled ? "停用" : "启用" }}
            </Button>
          </template>
        </li>
      </ul>
    </div>

    <Dialog
      :open="!!mode"
      :title="mode === 'create' ? '添加用户' : '重置密码'"
      :description="
        mode === 'create'
          ? undefined
          : `用户 · ${target?.username ?? ''}，修改后所有设备需要重新登录`
      "
      size="sm"
      @update:open="!$event && (mode = '')"
    >
      <form class="space-y-3" @submit.prevent="submit">
        <div v-if="mode === 'create'">
          <p class="mb-1 text-xs text-fg-muted">用户名</p>
          <Input v-model="name" aria-label="用户名" autofocus />
        </div>
        <div>
          <p class="mb-1 text-xs text-fg-muted">
            {{ mode === "create" ? "初始密码" : "新密码" }}
          </p>
          <Input
            v-model="password"
            type="password"
            aria-label="密码"
            placeholder="至少 12 个字符"
          />
        </div>
        <div>
          <p class="mb-1 text-xs text-fg-muted">确认密码</p>
          <Input v-model="repeat" type="password" aria-label="确认密码" />
        </div>
        <p v-if="error" class="text-xs text-danger" role="alert">{{ error }}</p>
        <div class="flex justify-end gap-2 pt-1">
          <Button @click="mode = ''">取消</Button>
          <Button type="submit" variant="primary" :loading="busy">确认</Button>
        </div>
      </form>
    </Dialog>

    <ConfirmDialog
      :open="!!toggling"
      :title="toggling?.enabled ? '停用账号' : '启用账号'"
      :description="
        toggling?.enabled
          ? '该用户将从所有设备退出，文件和相册继续保留。'
          : '该用户可以重新登录。'
      "
      :confirm-label="toggling?.enabled ? '停用' : '启用'"
      :danger="toggling?.enabled"
      @update:open="!$event && (toggling = null)"
      @confirm="toggle"
    />
  </div>
</template>
