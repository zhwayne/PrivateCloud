<script setup lang="ts">
import { ref } from "vue";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { UserPlus, KeyRound, ShieldCheck, UserRound } from "@lucide/vue";
import { api, ApiError, description } from "./api";
type User = {
  id: string;
  username: string;
  role: "admin" | "user";
  enabled: boolean;
};
const props = defineProps<{
  manage: boolean;
  username: string;
  admin: boolean;
}>();
const emit = defineEmits<{ changed: [] }>();
const cache = useQueryClient();
const users = useQuery({
  queryKey: ["users"],
  enabled: props.manage && props.admin,
  queryFn: () => api<{ items: User[] }>("/admin/users"),
  retry: false,
});
const dialog = ref<HTMLDialogElement>();
const mode = ref<
  "添加用户" | "重置密码" | "修改密码" | "停用账号" | "启用账号"
>("添加用户");
const selected = ref<User>();
const name = ref(""),
  current = ref(""),
  password = ref(""),
  repeat = ref(""),
  error = ref(""),
  notice = ref(""),
  busy = ref(false);
function reset() {
  current.value = password.value = repeat.value = error.value = "";
}
function open(action: typeof mode.value, user?: User) {
  reset();
  notice.value = "";
  mode.value = action;
  selected.value = user;
  name.value = user?.username ?? "";
  dialog.value?.showModal();
}
async function submit() {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const action = mode.value;
    const toggle = action === "停用账号" || action === "启用账号";
    if (!toggle) {
      if (password.value !== repeat.value) {
        error.value = "两次密码不一致";
        return;
      }
      if ([...password.value].length < 12 || !password.value.trim()) {
        error.value = "密码至少 12 个字符，不能全为空格";
        return;
      }
    }
    if (action === "修改密码") {
      await api("/account/password", "PUT", {
        current_password: current.value,
        password: password.value,
      });
      dialog.value?.close();
      emit("changed");
      return;
    }
    if (action === "添加用户") {
      if (!name.value.trim()) {
        error.value = "请输入用户名";
        return;
      }
      await api("/admin/users", "POST", {
        username: name.value.trim(),
        password: password.value,
      });
    } else if (selected.value) {
      await api(
        "/admin/users/" + selected.value.id,
        "PATCH",
        toggle
          ? { enabled: action === "启用账号" }
          : { password: password.value },
      );
    }
    dialog.value?.close();
    notice.value = action + "成功";
    await cache.invalidateQueries({ queryKey: ["users"] });
  } catch (e) {
    error.value =
      e instanceof ApiError && e.status === 409
        ? "用户名已存在，请换一个"
        : e instanceof ApiError && e.status === 403 && mode.value === "修改密码"
          ? "当前密码不正确"
          : description(e);
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <section class="accounts">
    <template v-if="!manage">
      <div class="person">
        <component :is="admin ? ShieldCheck : UserRound" />
        <div>
          <h2>{{ username }}</h2>
          <p>{{ admin ? "管理员" : "普通用户" }}</p>
        </div>
        <button class="primary" @click="open('修改密码')">
          <KeyRound />修改密码
        </button>
      </div>
    </template>
    <p v-else-if="!admin" role="alert">仅管理员可以管理用户。</p>
    <template v-else>
      <div class="intro">
        <p>每个账号有独立的文件和相册。停用账号会保留数据。</p>
        <button class="primary" @click="open('添加用户')">
          <UserPlus />添加用户
        </button>
      </div>
      <p v-if="notice" role="status">{{ notice }}</p>
      <p v-if="users.isPending.value">正在读取用户…</p>
      <p v-else-if="users.isError.value" role="alert">
        {{ description(users.error.value) }}
      </p>
      <div v-for="u in users.data.value?.items" :key="u.id" class="person">
        <component :is="u.role === 'admin' ? ShieldCheck : UserRound" />
        <div class="identity">
          <strong>{{ u.username }}</strong>
          <p>{{ u.role === "admin" ? "管理员 · 当前账号" : "普通用户" }}</p>
        </div>
        <span :class="{ off: !u.enabled }">{{
          u.enabled ? "正常" : "已停用"
        }}</span>
        <div v-if="u.role !== 'admin'" class="actions">
          <button @click="open('重置密码', u)">重置密码</button>
          <button
            :class="{ danger: u.enabled }"
            @click="open(u.enabled ? '停用账号' : '启用账号', u)"
          >
            {{ u.enabled ? "停用" : "启用" }}
          </button>
        </div>
      </div>
    </template>
    <dialog ref="dialog" @close="reset" aria-labelledby="account-title">
      <form @submit.prevent="submit">
        <h2 id="account-title">{{ mode }}</h2>
        <label v-if="mode === '添加用户'"
          >用户名<input
            v-model="name"
            placeholder="输入用户名"
            autocomplete="off"
            maxlength="64"
            required
        /></label>
        <p v-else-if="selected">用户 · {{ selected.username }}</p>
        <p v-if="mode === '停用账号'">
          该用户将从所有设备退出，文件和相册继续保留。
        </p>
        <p v-else-if="mode === '启用账号'">该用户可重新登录。</p>
        <template v-else>
          <p v-if="mode === '修改密码' || mode === '重置密码'">
            修改后，所有设备都需要重新登录。
          </p>
          <label v-if="mode === '修改密码'"
            >当前密码<input
              v-model="current"
              type="password"
              autocomplete="current-password"
              required
          /></label>
          <label
            >{{ mode === "添加用户" ? "初始密码" : "新密码"
            }}<input
              v-model="password"
              type="password"
              autocomplete="new-password"
              minlength="12"
              maxlength="256"
              placeholder="至少 12 个字符"
              required
          /></label>
          <label
            >确认密码<input
              v-model="repeat"
              type="password"
              autocomplete="new-password"
              placeholder="再次输入密码"
              required
          /></label>
        </template>
        <p v-if="error" role="alert">{{ error }}</p>
        <footer>
          <button type="button" :disabled="busy" @click="dialog?.close()">
            取消</button
          ><button class="primary" :disabled="busy">确认</button>
        </footer>
      </form>
    </dialog>
  </section>
</template>
<style scoped>
.accounts {
  max-width: 850px;
}
.intro,
.person,
.actions {
  display: flex;
  gap: 12px;
  align-items: center;
}
.intro {
  justify-content: space-between;
  margin-bottom: 18px;
}
.person {
  padding: 20px 4px;
  border-bottom: 1px solid var(--line);
  flex-wrap: wrap;
}
.person > svg {
  color: var(--accent);
  background: var(--soft);
  width: 42px;
  height: 42px;
  padding: 11px;
  border-radius: 50%;
}
.person > div:first-of-type {
  flex: 1;
  overflow-wrap: anywhere;
  min-width: 0;
}
.person strong {
  font-size: 16px;
}
.person span,
[role="status"] {
  color: var(--accent);
}
.person .off,
.accounts p:not([role]) {
  color: var(--muted);
}
.accounts label {
  display: block;
  margin-top: 16px;
}
.accounts input {
  margin-top: 6px;
}
dialog p {
  margin: 12px 0;
  overflow-wrap: anywhere;
}
@media (max-width: 560px) {
  .actions {
    width: 100%;
    justify-content: flex-end;
  }
  .intro {
    align-items: flex-start;
  }
}
</style>
