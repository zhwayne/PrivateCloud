<script setup lang="ts">
/** 登录与首次设置。首次使用时在服务器本机为管理员设置密码。 */
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { Cloud } from "@lucide/vue";
import { ApiError, describe } from "@/api/client";
import { useSession } from "@/stores/session";

import Button from "@/components/ui/Button.vue";
import Input from "@/components/ui/Input.vue";

const session = useSession();

const router = useRouter();

const username = ref("admin");
const password = ref("");
const repeat = ref("");
const error = ref("");
const busy = ref(false);

const setupMode = computed(() => session.setup?.required === true);
const blocked = computed(
  () => setupMode.value && session.setup?.local === false,
);

async function submit() {
  if (setupMode.value && password.value !== repeat.value) {
    error.value = "两次密码不一致";
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    await session.signIn(username.value.trim(), password.value);

    await router.replace("/files");
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      error.value = "用户名或密码不正确，或账号已停用";
    } else if (e instanceof ApiError && e.status === 409) {
      error.value = "管理员已设置，请直接登录";
    } else {
      error.value = describe(e);
    }
  } finally {
    password.value = "";
    repeat.value = "";
    busy.value = false;
  }
}
</script>

<template>
  <div class="flex h-full items-center justify-center bg-bg px-4">
    <form
      class="w-full max-w-sm rounded-lg border border-line bg-surface p-6 shadow-md"
      @submit.prevent="submit"
    >
      <div class="flex items-center gap-2">
        <div
          class="flex size-8 items-center justify-center rounded-md bg-accent text-fg-on-accent"
        >
          <Cloud class="size-4" />
        </div>
        <span class="text-[15px] font-semibold tracking-tight"
          >PrivateCloud</span
        >
      </div>

      <h1 class="mt-5 text-[17px] font-semibold">
        {{ setupMode ? "设置管理员" : "登录私人云" }}
      </h1>
      <p class="mt-1 text-xs leading-relaxed text-fg-muted">
        {{
          blocked
            ? "请先在服务器本机通过回环地址完成设置。"
            : setupMode
              ? "首次使用，请为管理员 admin 设置密码。之后可以在用户管理中分配账号。"
              : "请使用管理员分配的账号登录。"
        }}
      </p>

      <div v-if="session.failed" class="mt-4 text-sm" role="alert">
        无法连接服务器，请检查网络。<Button @click="router.go(0)">重试</Button>
      </div>
      <template v-else-if="!blocked">
        <div class="mt-4 space-y-3">
          <div>
            <p class="mb-1 text-xs text-fg-muted">用户名</p>
            <Input
              v-model="username"
              aria-label="用户名"
              :disabled="setupMode"
              placeholder="输入用户名"
            />
          </div>
          <div>
            <p class="mb-1 text-xs text-fg-muted">
              {{ setupMode ? "管理员密码" : "密码" }}
            </p>
            <Input
              v-model="password"
              type="password"
              aria-label="密码"
              :placeholder="setupMode ? '至少 12 个字符' : '输入密码'"
            />
          </div>
          <div v-if="setupMode">
            <p class="mb-1 text-xs text-fg-muted">确认密码</p>
            <Input
              v-model="repeat"
              type="password"
              aria-label="确认密码"
              placeholder="再次输入密码"
            />
          </div>
        </div>

        <p v-if="error" class="mt-3 text-xs text-danger" role="alert">
          {{ error }}
        </p>

        <Button
          type="submit"
          variant="primary"
          size="lg"
          class="mt-4 w-full"
          :loading="busy"
          :disabled="!username.trim() || !password"
        >
          {{ setupMode ? "设置并登录" : "登录" }}
        </Button>
      </template>
    </form>
  </div>
</template>
