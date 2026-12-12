<script setup lang="ts">
import { computed, ref, watch, onMounted, onUnmounted } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/vue-query";
import {
  Cloud,
  Users,
  UserRound,
  Folder,
  FolderPlus,
  Upload,
  ArrowDownUp,
  Trash2,
  LogOut,
  Search,
  HardDrive,
  RefreshCw,
  File,
  ChevronRight,
  X,
  Download,
  FolderOpen,
  House,
} from "@lucide/vue";
import {
  api,
  ApiError,
  base,
  setSession,
  description,
  size,
  selection,
  type Entry,
  type Page,
} from "./api";
import Accounts from "./Accounts.vue";
import Photos from "./Photos.vue";
import { Images } from "@lucide/vue";
import { useUploads } from "./uploads";
const route = useRoute(),
  router = useRouter(),
  cache = useQueryClient(),
  queue = useUploads();
type Session = { username: string; role: "admin" | "user"; csrf_token: string };
const session = ref<Session>();
const setup = ref(false),
  local = ref(true),
  username = ref(""),
  confirmPassword = ref("");
const logged = ref(false),
  boot = ref(true),
  password = ref(""),
  error = ref(""),
  busy = ref(false);
const askName = window.prompt.bind(window);
const nav = computed(
  () =>
    [
      ["files", "我的文件", Folder],
      ["photos", "云端相册", Images],
      ["transfers", "传输", ArrowDownUp],
      ["trash", "回收站", Trash2],
      ["status", "服务器", HardDrive],
      ...(session.value?.role === "admin"
        ? [["users", "用户管理", Users] as const]
        : []),
      ["account", "我的账号", UserRound],
    ] as const,
);
const view = computed(() => route.path.split("/")[1]);
const folder = computed(() => String(route.params.id || ""));
const search = ref(""),
  sort = ref("name"),
  selected = ref<string[]>([]),
  input = ref<HTMLInputElement>();
const drive = useInfiniteQuery({
  queryKey: computed(() => [
    "drive",
    view.value,
    folder.value,
    search.value,
    sort.value,
  ]),
  enabled: computed(
    () => logged.value && ["files", "trash"].includes(view.value),
  ),
  initialPageParam: "",
  queryFn: ({ pageParam }) => {
    const query = new URLSearchParams({ sort: sort.value });
    if (pageParam) query.set("cursor", pageParam);
    if (folder.value) query.set("parent_id", folder.value);
    if (search.value) query.set("q", search.value);
    return api<Page>(
      (view.value === "trash" ? "/trash" : "/nodes") + "?" + query,
    );
  },
  getNextPageParam: (page) => page.next_cursor,
  retry: false,
});
const rows = computed(
  () => drive.data.value?.pages.flatMap((p) => p.items) ?? [],
);
const chosen = computed(() => selection(rows.value, selected.value));
const root = computed(() => drive.data.value?.pages[0]?.root_id || "");
const current = computed(() => folder.value || root.value);
const status = useQuery({
  queryKey: ["status"],
  queryFn: () =>
    api<{
      total: number;
      free: number;
      storage_issues: number;
      low_space: boolean;
      backup: null | {
        snapshot: string;
        files: number;
        same_volume: number;
        issues: number;
      };
      scans: {
        device: string;
        epoch: string;
        completed: number;
        access: string;
        sequence: number;
        failures: number;
        unread: number;
      }[];
    }>("/status"),
  enabled: logged,
  refetchInterval: 30000,
});
const crumbs = useQuery({
  queryKey: computed(() => ["drive", "ancestors", folder.value]),
  enabled: computed(() => logged.value && !!folder.value),
  queryFn: async () => {
    let id: string | null = folder.value;
    const list: Entry[] = [];
    while (id) {
      const n: Entry = await api("/nodes/" + id);
      if (n.parent_id) list.unshift(n);
      id = n.parent_id;
    }
    return list;
  },
});
watch(
  () => route.path,
  () => {
    selected.value = [];
    search.value = "";
    error.value = "";
  },
);
watch(search, () => (selected.value = []));
async function guard(action: () => Promise<unknown>) {
  error.value = "";
  try {
    await action();
  } catch (e) {
    error.value = description(e);
  }
}
async function signIn(initial = false) {
  busy.value = true;
  error.value = "";
  try {
    if (initial) {
      const state = await api<{ required: boolean; local: boolean }>("/setup");
      setup.value = state.required;
      local.value = state.local;
      if (setup.value) {
        username.value = "admin";
        return;
      }
    } else if (setup.value) {
      if (password.value !== confirmPassword.value) {
        error.value = "两次密码不一致";
        return;
      }
      await api("/setup", "POST", { password: password.value });
      setup.value = false;
    }
    const res = initial
      ? await api<Session>("/sessions/current")
      : await api<Session>("/sessions", "POST", {
          username: username.value.trim(),
          password: password.value,
        });
    session.value = res;
    setSession(res.csrf_token);
    logged.value = true;
    if (
      route.path === "/login" ||
      route.path === "/" ||
      (view.value === "users" && res.role !== "admin")
    )
      await router.replace("/files");
    await guard(queue.restore);
  } catch (e) {
    if (e instanceof ApiError && e.status === 409 && setup.value) {
      setup.value = false;
      error.value = "管理员已设置，请登录";
    } else if (!initial || !(e instanceof ApiError && e.status === 401))
      error.value =
        e instanceof ApiError && e.status === 401
          ? "用户名或密码不正确，或账号已停用"
          : description(e);
  } finally {
    password.value = "";
    confirmPassword.value = "";
    busy.value = false;
    boot.value = false;
  }
}
function clear() {
  logged.value = false;
  session.value = undefined;
  username.value = "";
  queue.reset();
  setSession("");
  cache.clear();
  selected.value = [];
  search.value = "";
  close();
  error.value = "";
  void router.replace("/login");
}
async function logout() {
  await api("/sessions/current", "DELETE");
  clear();
}
onMounted(() => {
  window.addEventListener("session-expired", clear);
  void signIn(true);
});
onUnmounted(() => window.removeEventListener("session-expired", clear));
async function refresh() {
  selected.value = [];
  await Promise.all([
    cache.invalidateQueries({ queryKey: ["drive"] }),
    cache.invalidateQueries({ queryKey: ["status"] }),
    cache.invalidateQueries({ queryKey: ["photos"] }),
    cache.invalidateQueries({ queryKey: ["users"] }),
  ]);
}
function upload(files: FileList | null) {
  if (!files?.length || !current.value || view.value !== "files") return;
  queue.add(Array.from(files), current.value);
  if (input.value) input.value.value = "";
  void router.push("/transfers");
}
const dialog = ref<HTMLDialogElement>(),
  mode = ref(""),
  value = ref(""),
  preview = ref(""),
  previewError = ref("");
const locations = ref<{ id: string; name: string }[]>([]),
  folders = ref<Entry[]>([]);
const destination = computed(() => locations.value.at(-1)?.id || root.value);
let generation = 0;
function close() {
  generation++;
  if (preview.value) URL.revokeObjectURL(preview.value);
  preview.value = "";
  previewError.value = "";
  dialog.value?.close();
  mode.value = "";
  value.value = "";
  folders.value = [];
  locations.value = [];
}
async function browse() {
  const list: Entry[] = [];
  let cursor: string | null = null;
  do {
    const page: Page = await api(
      "/nodes?parent_id=" +
        destination.value +
        (cursor ? "&cursor=" + cursor : ""),
    );
    list.push(
      ...page.items.filter(
        (i) => i.kind === "folder" && !selected.value.includes(i.id),
      ),
    );
    cursor = page.next_cursor;
  } while (cursor);
  folders.value = list;
}
// 同一弹窗重试同一操作必须沿用原键，否则丢失响应后可能重复复制。
let requestKey = "",
  fingerprint = "";
const video = ref(false);
async function addPhoto() {
  const node = chosen.value[0];
  if (!node) return;
  const headers = {
    "Idempotency-Key": crypto.randomUUID(),
    "If-Match": String(node.revision),
  };
  const snapshot = generation;
  for (let i = 0; i < 90 && snapshot === generation && logged.value; i++) {
    const result = await api<{ pending?: boolean }>(
      "/nodes/" + node.id + "/import",
      "POST",
      {},
      headers,
    );
    if (!result.pending) {
      await cache.invalidateQueries({ queryKey: ["photos"] });
      await router.push("/photos");
      return;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (snapshot === generation) throw new Error("处理超时，请稍后重试");
}
function show(action: string) {
  fingerprint = "";
  mode.value = action;
  value.value = action === "重命名" ? chosen.value[0].name : "";
  dialog.value?.showModal();
  if (["复制", "移动"].includes(action)) void guard(browse);
}
async function open(n: Entry) {
  if (view.value === "trash") return;
  if (n.kind === "folder") {
    await router.push("/files/" + n.id);
    return;
  }
  selected.value = [n.id];
  show("预览");
  const id = ++generation;
  // 关闭弹窗或退出后，先前的轮询结果不得重新挂到页面。
  for (let i = 0; i < 30 && id === generation; i++) {
    const r = await fetch(base + "/nodes/" + n.id + "/preview");
    if (id !== generation) return;
    if (r.status === 401) {
      clear();
      return;
    }
    if (r.status === 202) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      continue;
    }
    if (r.ok) {
      video.value = r.headers.get("content-type") === "video/mp4";
      const blob = await r.blob();
      if (id === generation) preview.value = URL.createObjectURL(blob);
      return;
    }
    break;
  }
  if (id === generation) previewError.value = "暂无预览，可下载原件查看";
}
async function submit() {
  const n = chosen.value[0];
  const next = JSON.stringify([
    mode.value,
    current.value,
    value.value,
    destination.value,
    chosen.value.map((i) => [i.id, i.revision]),
  ]);
  if (next !== fingerprint) {
    fingerprint = next;
    requestKey = crypto.randomUUID();
  }
  const key = { "Idempotency-Key": requestKey };
  if (mode.value === "新建文件夹")
    await api(
      "/nodes",
      "POST",
      { parent_id: current.value, name: value.value },
      key,
    );
  else if (mode.value === "重命名")
    await api(
      "/nodes/" + n.id,
      "PATCH",
      { name: value.value },
      { "If-Match": String(n.revision) },
    );
  else if (mode.value === "永久删除") {
    const match = { "If-Match": String(n.revision) };
    const path = "/trash/" + n.id;
    const scope = await api<{ count: number; confirmation: string }>(
      path + "/scope",
      "GET",
      undefined,
      match,
    );
    if (
      !confirm(
        "永久删除「" +
          n.name +
          "」及其内容，共 " +
          scope.count +
          " 项？操作不可撤销。",
      )
    )
      return;
    await api(path, "DELETE", undefined, {
      ...match,
      "Confirm-Deletion": scope.confirmation,
    });
  } else {
    const action: Record<string, string> = {
      复制: "copy",
      移动: "move",
      移入回收站: "trash",
      恢复: "restore",
    };
    const items = chosen.value.map((i) => ({
      node: i.id,
      revision: i.revision,
      action: action[mode.value],
      destination: ["复制", "移动"].includes(mode.value)
        ? { parent_id: destination.value, name: i.name }
        : undefined,
    }));
    const res = await api<{ items: { index: number; status: number }[] }>(
      "/node-actions",
      "POST",
      { items },
      key,
    );
    const failed = res.items.filter((i) => i.status !== 200);
    if (failed.length) {
      const names = failed.map((i) => chosen.value[i.index]);
      close();
      await refresh();
      selected.value = names.map((i) => i.id);
      error.value =
        "未完成：" +
        names.map((i) => i.name).join("、") +
        "。请检查重名或版本冲突。";
      return;
    }
  }
  close();
  await refresh();
}
const active = computed(
  () => queue.tasks.filter((t) => t.phase !== "已完成").length,
);
</script>
<template>
  <div v-if="boot" class="center">正在连接…</div>
  <div v-else-if="!logged" class="center login">
    <form @submit.prevent="signIn(false)">
      <div class="brand"><Cloud />PrivateCloud</div>
      <h1>{{ setup ? "设置管理员" : "登录私人云" }}</h1>
      <p v-if="setup && !local">请先在服务器本机通过回环地址设置管理员。</p>
      <template v-else>
        <p>
          {{
            setup
              ? "首次使用，请为管理员 admin 设置密码。之后可在用户管理中分配账号。"
              : "请使用管理员分配的账号登录"
          }}
        </p>
        <label
          >用户名<input
            v-model="username"
            :readonly="setup"
            placeholder="输入用户名"
            autocomplete="username"
            maxlength="64"
            required
        /></label>
        <label
          >{{ setup ? "管理员密码" : "密码"
          }}<input
            type="password"
            v-model="password"
            :placeholder="setup ? '至少 12 个字符' : '输入密码'"
            :autocomplete="setup ? 'new-password' : 'current-password'"
            :minlength="setup ? 12 : undefined"
            maxlength="256"
            required
        /></label>
        <label v-if="setup"
          >确认密码<input
            v-model="confirmPassword"
            type="password"
            placeholder="再次输入密码"
            autocomplete="new-password"
            required
        /></label>
        <button class="primary" :disabled="busy">
          {{ setup ? "设置并登录" : "登录" }}
        </button>
      </template>
      <p role="alert" v-if="error">{{ error }}</p>
    </form>
  </div>
  <div v-else class="shell">
    <aside>
      <div class="brand"><Cloud />PrivateCloud</div>
      <nav>
        <RouterLink
          v-for="[path, label, icon] in nav"
          :key="path"
          :to="'/' + path"
          :class="{ current: view === path }"
          ><component :is="icon" />{{ label
          }}<small v-if="path === 'transfers' && active">{{
            active
          }}</small></RouterLink
        >
      </nav>
      <div class="capacity" v-if="status.data.value">
        <span>本机存储</span
        ><progress
          :max="status.data.value.total"
          :value="status.data.value.total - status.data.value.free"
        />{{ size(status.data.value.free) }} 可用
      </div>
      <button @click="guard(logout)" aria-label="退出登录">
        <LogOut />退出登录
      </button>
    </aside>
    <main>
      <header>
        <h1>{{ nav.find((i) => i[0] === view)?.[1] }}</h1>
        <label v-if="view === 'files'" class="search"
          ><Search /><input v-model="search" placeholder="搜索全部文件"
        /></label>
        <button @click="guard(refresh)" aria-label="刷新"><RefreshCw /></button>
      </header>
      <p v-if="error" role="alert">{{ error }}</p>
      <Accounts
        v-if="session && (view === 'account' || view === 'users')"
        :key="view"
        :manage="view === 'users'"
        :username="session.username"
        :admin="session.role === 'admin'"
        @changed="clear"
      />
      <Photos v-else-if="view === 'photos'" />
      <section v-else-if="view === 'status'">
        <p v-if="status.isError.value">无法读取状态</p>
        <dl v-else-if="status.data.value">
          <dt>本机服务</dt>
          <dd>已连接</dd>
          <dt>可用空间</dt>
          <dd>
            {{ size(status.data.value.free) }} /
            {{ size(status.data.value.total) }}
          </dd>
          <dt>启动对账异常</dt>
          <dd>{{ status.data.value.storage_issues }} 项</dd>
          <dt>空间预警</dt>
          <dd>
            {{ status.data.value.low_space ? "不足 1 GB，请释放空间" : "正常" }}
          </dd>
          <template v-if="session?.role === 'admin'">
            <dt>最近校验的副本</dt>
            <dd v-if="status.data.value.backup">
              {{
                new Date(status.data.value.backup.snapshot).toLocaleString()
              }}
              · {{ status.data.value.backup.files }} 个文件 ·
              {{
                status.data.value.backup.same_volume
                  ? "同卷副本"
                  : "不同卷，介质独立性未验证"
              }}
              · {{ status.data.value.backup.issues }} 项提示
            </dd>
            <dd v-else>暂无校验记录</dd>
          </template>
          <dt>设备批次</dt>
          <dd>
            <p
              v-for="scan in status.data.value.scans"
              :key="scan.device + scan.epoch"
            >
              设备 {{ scan.device.slice(0, 8) }} ·
              {{ new Date(scan.completed * 1000).toLocaleString() }} · 第
              {{ scan.sequence }} 批 ·
              {{ scan.access === "limited" ? "有限授权" : "完整授权" }} · 未读
              {{ scan.unread }} · 失败 {{ scan.failures }}
            </p>
            <span v-if="!status.data.value.scans.length">尚无设备提交</span>
          </dd>
        </dl>
      </section>
      <section v-else-if="view === 'transfers'">
        <div class="empty" v-if="!queue.tasks.length">
          <ArrowDownUp />暂无传输任务
        </div>
        <article v-for="t in queue.tasks" :key="t.key">
          <div class="grow min-w-0">
            <strong>{{ t.name }}</strong>
            <p>
              {{ t.phase }} · {{ size(t.offset) }} / {{ size(t.size) }}
              {{ t.error }}
            </p>
            <progress :value="t.offset" :max="t.size || 1" />
          </div>
          <button
            v-if="['等待', '上传中', '校验中'].includes(t.phase)"
            @click="queue.pause(t)"
          >
            暂停
          </button>
          <button
            v-else-if="t.phase === '重名'"
            @click="
              guard(async () => {
                const name = askName('新的文件名', t.name);
                if (name) await queue.rename(t, name);
              })
            "
          >
            改名
          </button>
          <button
            v-else-if="t.file && t.phase !== '已完成'"
            @click="queue.resume(t)"
          >
            重试
          </button>
          <label
            v-if="['待重选', '失败', '已暂停'].includes(t.phase)"
            class="button"
            >重新选择<input
              type="file"
              hidden
              @change="
                queue.resume(t, ($event.target as HTMLInputElement).files?.[0])
              "
          /></label>
          <button
            v-if="t.phase !== '已完成'"
            @click="guard(() => queue.cancel(t))"
          >
            取消
          </button>
        </article>
      </section>
      <section
        v-else
        @dragover.prevent
        @drop.prevent="upload($event.dataTransfer?.files ?? null)"
      >
        <div class="toolbar" v-if="view === 'files'">
          <button class="primary" @click="input?.click()" :disabled="!current">
            <Upload />上传文件
          </button>
          <input
            type="file"
            multiple
            hidden
            ref="input"
            @change="upload(input?.files ?? null)"
          />
          <button @click="show('新建文件夹')" :disabled="!current">
            <FolderPlus />新建文件夹
          </button>
          <select v-model="sort" aria-label="排序">
            <option value="name">按名称</option>
            <option value="size">按大小</option>
            <option value="created">按时间</option>
          </select>
        </div>
        <div v-if="view === 'files'" class="crumbs">
          <RouterLink to="/files" @click="search = ''"
            ><House />全部文件</RouterLink
          >
          <template v-if="!search"
            ><span v-for="n in crumbs.data.value" :key="n.id"
              ><ChevronRight /><RouterLink :to="'/files/' + n.id">{{
                n.name
              }}</RouterLink></span
            ></template
          ><span v-else> / 搜索结果</span>
        </div>
        <div class="toolbar selected" v-if="chosen.length">
          <span>已选 {{ chosen.length }} 项</span>
          <template v-if="view === 'files'">
            <button
              v-if="chosen.length === 1 && chosen[0].kind === 'file'"
              :disabled="busy"
              @click="
                busy = true;
                guard(addPhoto).finally(() => (busy = false));
              "
            >
              {{ busy ? "正在导入…" : "加入时间轴" }}
            </button>
            <button v-if="chosen.length === 1" @click="show('重命名')">
              重命名
            </button>
            <button
              v-for="a in ['复制', '移动', '移入回收站']"
              :key="a"
              @click="show(a)"
            >
              {{ a }}
            </button></template
          >
          <template v-else
            ><button @click="show('恢复')">恢复</button
            ><button
              v-if="chosen.length === 1"
              class="danger"
              @click="show('永久删除')"
            >
              永久删除
            </button></template
          >
          <button @click="selected = []" aria-label="取消选择"><X /></button>
        </div>
        <p v-if="drive.isError.value" role="alert">无法读取目录，请刷新重试</p>
        <p v-else-if="drive.isPending.value">读取中…</p>
        <div class="empty" v-else-if="!rows.length">
          <FolderOpen /><strong>{{
            view === "trash"
              ? "回收站为空"
              : search
                ? "没有匹配的文件"
                : "这里还没有文件"
          }}</strong
          ><span v-if="view === 'files' && !search"
            >拖入文件，或点击上方的上传按钮</span
          >
        </div>
        <template v-else
          ><div class="row heading">
            <input
              type="checkbox"
              aria-label="全选"
              :checked="chosen.length === rows.length"
              @change="
                selected =
                  chosen.length === rows.length ? [] : rows.map((n) => n.id)
              "
            /><span>名称</span><span>大小</span
            ><span class="date">创建日期</span>
          </div>
          <div
            class="row"
            v-for="n in rows"
            :key="n.id"
            :class="{ picked: selected.includes(n.id) }"
          >
            <input
              type="checkbox"
              v-model="selected"
              :value="n.id"
              :aria-label="'选择 ' + n.name"
            />
            <button class="name" @click="guard(() => open(n))">
              <Folder v-if="n.kind === 'folder'" class="folder" /><File
                v-else
              /><span>{{ n.name }}</span>
            </button>
            <span>{{ size(n.size) }}</span><span class="date">{{
              new Date(n.created_at).toLocaleDateString()
            }}</span>
            <a
              v-if="n.kind === 'file' && view === 'files' && n.available"
              :href="base + '/nodes/' + n.id + '/content'"
              aria-label="下载"
              ><Download
            /></a>
          </div>
          <button v-if="drive.hasNextPage.value" @click="drive.fetchNextPage()">
            加载更多
          </button></template
        >
      </section>
    </main>
    <dialog ref="dialog" @cancel.prevent="close">
      <form @submit.prevent="guard(submit)">
        <header>
          <h2>{{ mode }}</h2>
          <button type="button" @click="close" aria-label="关闭"><X /></button>
        </header>
        <p v-if="error" role="alert">{{ error }}</p>
        <template v-if="mode === '预览' && chosen[0]"
          ><video
            v-if="video && preview"
            :src="preview"
            controls
            playsinline
          /><img v-else-if="preview" :src="preview" alt="图片预览" />
          <p v-else>{{ previewError || "正在生成预览…" }}</p>
          <a :href="base + '/nodes/' + chosen[0].id + '/content'"
            ><Download />下载原件</a
          ></template
        >
        <template v-else>
          <input
            v-if="['新建文件夹', '重命名'].includes(mode)"
            v-model="value"
            autofocus
            required
            placeholder="输入名称"
          />
          <div v-else-if="['移动', '复制'].includes(mode)" class="targets">
            <button
              type="button"
              @click="
                locations.pop();
                guard(browse);
              "
            >
              ← {{ locations.at(-1)?.name || "全部文件" }}
            </button>
            <button
              v-for="f in folders"
              :key="f.id"
              type="button"
              @click="
                locations.push(f);
                guard(browse);
              "
            >
              <Folder />{{ f.name }}
            </button>
          </div>
          <p v-else>{{ mode }}所选的 {{ chosen.length }} 项？</p>
          <footer>
            <button type="button" @click="close">取消</button
            ><button class="primary">确定</button>
          </footer>
        </template>
      </form>
    </dialog>
  </div>
</template>
