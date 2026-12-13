<script setup lang="ts">
/** 我的账号：身份信息与修改密码。修改密码后所有设备都需要重新登录。 */
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { KeyRound, ShieldCheck, UserRound } from "@lucide/vue";
import { changePassword } from "@/api/accounts";
import { ApiError, describe } from "@/api/client";
import { toast } from "@/lib/toast";
import { useSession } from "@/stores/session";
import { usePrefs } from "@/stores/prefs";
import { useTransfers } from "@/stores/transfers";
import PageHeader from "@/components/layout/PageHeader.vue";
import Button from "@/components/ui/Button.vue";
import Dialog from "@/components/ui/Dialog.vue";
import Input from "@/components/ui/Input.vue";
import Badge from "@/components/ui/Badge.vue";

const session = useSession();
const prefs = usePrefs();
const transfers = useTransfers();
const router = useRouter();

const open = ref(false);
const current = ref("");
const next = ref("");
const repeat = ref("");
const error = ref("");
const busy = ref(false);

const roleLabel = computed(() => (session.isAdmin ? "管理员" : "普通用户"));

function reset() {
  current.value = "";
  next.value = "";
  repeat.value = "";
  error.value = "";
}

function validate() {
  if (next.value !== repeat.value) return "两次密码不一致";
  if ([...next.value].length < 12 || !next.value.trim())
    return "密码至少 12 个字符，不能全为空格";
  return "";
}

async function submit() {
  const message = validate();
  if (message) {
    error.value = message;
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    await changePassword(current.value, next.value);
    open.value = false;
    reset();
    toast.success("密码已修改，请重新登录");
    await session.signOut();
    prefs.reset();
    transfers.reset();
    await router.replace("/login");
  } catch (e) {
    error.value =
      e instanceof ApiError && e.status === 403
        ? "当前密码不正确"
        : describe(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <PageHeader>
      <div class="min-w-0 flex-1">
        <h1 class="text-[14px] font-semibold">我的账号</h1>
        <p class="text-xs text-fg-muted">账号信息与登录密码。</p>
      </div>
    </PageHeader>

    <div class="min-h-0 flex-1 overflow-auto p-4">
      <section
        class="flex max-w-xl items-center gap-3 rounded-lg border border-line bg-surface p-4"
      >
        <div
          class="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent"
        >
          <ShieldCheck v-if="session.isAdmin" class="size-5" />
          <UserRound v-else class="size-5" />
        </div>
        <div class="min-w-0 flex-1">
          <p class="truncate text-[14px] font-medium">
            {{ session.session?.username }}
          </p>
          <Badge class="mt-1" :tone="session.isAdmin ? 'accent' : 'neutral'">{{
            roleLabel
          }}</Badge>
        </div>
        <Button variant="primary" @click="open = true"
          ><KeyRound />修改密码</Button
        >
      </section>
    </div>

    <Dialog
      :open="open"
      title="修改密码"
      description="修改后，所有设备都需要重新登录。"
      size="sm"
      @update:open="open = $event"
    >
      <form class="space-y-3" @submit.prevent="submit">
        <div>
          <p class="mb-1 text-xs text-fg-muted">当前密码</p>
          <Input
            v-model="current"
            type="password"
            aria-label="当前密码"
            autofocus
          />
        </div>
        <div>
          <p class="mb-1 text-xs text-fg-muted">新密码</p>
          <Input
            v-model="next"
            type="password"
            aria-label="新密码"
            placeholder="至少 12 个字符"
          />
        </div>
        <div>
          <p class="mb-1 text-xs text-fg-muted">确认新密码</p>
          <Input v-model="repeat" type="password" aria-label="确认新密码" />
        </div>
        <p v-if="error" class="text-xs text-danger" role="alert">{{ error }}</p>
        <div class="flex justify-end gap-2 pt-1">
          <Button @click="open = false">取消</Button>
          <Button type="submit" variant="primary" :loading="busy">确认</Button>
        </div>
      </form>
    </Dialog>
  </div>
</template>
