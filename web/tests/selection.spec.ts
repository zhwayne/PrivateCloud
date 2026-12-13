import { test, expect, type Page } from "@playwright/test";
import { login } from "./support";

// 选择相关的验收用十万项夹具：分页只按需生成，浏览器里从不持有整库数据。
// 服务端的选择解析在这里用同一套语义复算数量，用于核对客户端提交的描述。
// 组内成员按小时分布，跨越十年以上，足以覆盖跨日期分组和跨分页的选择。
const total = 100000;
const pageSize = 50;
const base = Date.UTC(2026, 10, 30, 12, 0, 0);

type Row = { id: string; order_key: string; taken: string };

function row(i: number): Row {
  const taken = new Date(base - i * 3600_000).toISOString();
  return { id: String(i + 1), order_key: taken, taken };
}

function hit(terms: any[], all: boolean, item: Row) {
  if (all) return true;
  return terms.some((term) => {
    if (term.id) return term.id === item.id;
    if (term.lo !== undefined || term.hi !== undefined)
      return (
        item.order_key + "!" + item.id >= (term.lo ?? "") &&
        item.order_key + "!" + item.id <= (term.hi ?? "")
      );
    const time = Date.parse(item.taken) / 1000;
    return time >= term.from && time < term.to;
  });
}

function count(sel: any) {
  if (!sel || (!sel.all && !(sel.plus ?? []).length)) return 0;
  let n = 0;
  for (let i = 0; i < total; i++) {
    const item = row(i);
    if (
      hit(sel.plus ?? [], !!sel.all, item) &&
      !hit(sel.minus ?? [], false, item)
    )
      n++;
  }
  return n;
}

async function timeline(page: Page) {
  const state = { pages: 0, posts: [] as any[] };
  await page.route(/\/api\/v1\/assets(\?|$)/, (route) => {
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get("cursor") || 0);
    const end = Math.min(offset + pageSize, total);
    state.pages++;
    return route.fulfill({
      json: {
        items: Array.from({ length: end - offset }, (_, i) => ({
          ...row(offset + i),
          kind: "photo",
          version: 1,
          revision: 1,
          metadata: {},
        })),
        next_cursor: end < total ? String(end) : null,
      },
    });
  });
  await page.route(/\/api\/v1\/assets\/\d+\/preview/, (route) => {
    const n = Number(route.request().url().split("/").at(-2));
    return route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="hsl(${(n * 37) % 360},45%,60%)"/></svg>`,
    });
  });
  await page.route(/\/api\/v1\/assets\/\d+$/, (route) => {
    const id = route.request().url().split("/").at(-1)!;
    const item = row(Number(id) - 1);
    return route.fulfill({
      json: {
        ...item,
        kind: "photo",
        version: 1,
        revision: 1,
        favorite: false,
        source: "cloud",
        original_taken: item.taken,
        adjusted_taken: null,
        caption: "",
        albums: [],
        metadata: {},
        resources: [],
      },
    });
  });
  await page.route(/\/api\/v1\/photo-actions/, (route) =>
    route.fulfill({ json: { count: 0 } }),
  );
  await page.route(/\/api\/v1\/photo-selection(\?|$)/, (route) => {
    const url = new URL(route.request().url());
    const sel = JSON.parse(url.searchParams.get("sel") || "null");
    if (route.request().method() === "POST") {
      state.posts.push(route.request().postDataJSON());
      return route.fulfill({ json: { count: count(sel) } });
    }
    return route.fulfill({ json: { snapshot: "fixture", count: count(sel) } });
  });
  return state;
}

async function chosen(page: Page) {
  const text =
    (await page
      .locator("[data-count]")
      .allTextContents()
      .then((items) => items.join(""))) || "";
  return Number(text.match(/已选 (\d+) 项/)?.[1] ?? 0);
}

// 找到一个在网格容器内、但不在照片和标题上的空白点，用来开始框选。
async function blank(page: Page) {
  const bounds = (await page.locator("[data-timeline]").boundingBox())!;
  const first = (await page.locator("[data-asset]").first().boundingBox())!;
  return { x: bounds.x + 2, y: first.y + 3 };
}

// 先挂请求夹具再进入相册，避免首屏请求用到真实库。
async function open(page: Page) {
  await login(page);
  await page.getByRole("link", { name: "时间轴" }).click();
}

test("单击打开预览，双击与右键在保留选择的同时查看详情", async ({ page }) => {
  const state = await timeline(page);
  await open(page);
  const tiles = page.locator("[data-asset] [aria-pressed]");
  await expect(tiles.nth(pageSize - 1)).toBeAttached();
  await tiles.first().click();
  const viewer = page.getByRole("dialog");
  await expect(viewer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  // 勾选控件与修饰键都能建立选择，选择期间单击改为切换该项，不再预览。
  await tiles.nth(2).hover();
  await page.locator("[data-asset] [role=checkbox]").nth(2).click();
  await tiles.nth(4).hover();
  await page.locator("[data-asset] [role=checkbox]").nth(4).click();
  await expect.poll(() => chosen(page)).toBe(2);
  await page.locator("[data-timeline]").evaluate((el) => el.scrollTo(0, 24));
  const top = await page
    .locator("[data-timeline]")
    .evaluate((el) => el.scrollTop);
  // 右键菜单打开详情，返回后选择与滚动位置都不变。
  const target = (await tiles.nth(6).boundingBox())!;
  await page.mouse.click(target.x + 50, target.y + 50, { button: "right" });
  await page.getByRole("menu").getByText("查看详情与下载").click();
  await expect(viewer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect.poll(() => chosen(page)).toBe(2);
  expect(
    await page.locator("[data-timeline]").evaluate((el) => el.scrollTop),
  ).toBe(top);
  // 双击总是打开预览，与是否处于选择状态无关。
  await tiles.nth(8).dblclick();
  await expect(viewer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
});

test("修饰键追加、Shift 跨分组和全选、Esc 退出", async ({ page }) => {
  const state = await timeline(page);
  await open(page);
  const tiles = page.locator("[data-asset] [aria-pressed]");
  await expect(tiles.nth(pageSize - 1)).toBeAttached();
  await tiles.first().hover();
  await page.locator("[data-asset] [role=checkbox]").first().click();
  await expect.poll(() => chosen(page)).toBe(1);
  // Command 单击追加与取消；macOS 上 Control 单击等于右键，走同一套命令键处理。
  await tiles.nth(3).click({ modifiers: ["Meta"] });
  await expect.poll(() => chosen(page)).toBe(2);
  await tiles.nth(3).click({ modifiers: ["Meta"] });
  await expect.poll(() => chosen(page)).toBe(1);
  // Shift 从锚点连续选到目标，中间跨过的日期分组一并选中。
  await tiles.nth(20).click({ modifiers: ["Shift"] });
  const span = await chosen(page);
  // 锚点是最后一次点过的第 4 张，范围 4..21 共 18 项。
  expect(span).toBe(18);
  await expect(page.getByLabel(/的全部照片/).nth(1)).toBeChecked({
    indeterminate: true,
  });
  await expect(page.getByLabel(/的全部照片/).nth(2)).toBeAttached();
  // 命令键全选整库，包含尚未加载的分页。
  await page.keyboard.press("Meta+a");
  await expect(page.locator("[data-count]")).toHaveText(
    /已选 100000 项（跨全部页面）/,
  );
  await tiles.nth(30).click();
  await expect(page.locator("[data-count]")).toHaveText(
    /已选 99999 项（跨全部页面）/,
  );
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-count]")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "全选", exact: true }),
  ).toBeVisible();
  await expect(tiles.nth(30)).not.toHaveAttribute("aria-pressed", "true");
});

test("日期分组三态与补齐整组", async ({ page }) => {
  await timeline(page);
  await open(page);
  await expect(
    page.locator("[data-asset] [aria-pressed]").nth(pageSize - 1),
  ).toBeAttached();
  const group = page.getByLabel(/的全部照片/).first();
  // 进入选择模式不改变网格布局：工具栏保持同一高度，网格不跳动。
  const top = async () =>
    (await page.locator("[data-timeline]").boundingBox())!.y;
  const before = await top();
  await group.click();
  expect(await top()).toBe(before);
  await expect.poll(() => chosen(page)).toBeGreaterThan(1);
  const first = await chosen(page);
  expect(first).toBeGreaterThan(1);
  await expect(group).toBeChecked();
  // 取消组内一张，组标题变成半选。
  await page.locator("[data-asset] [role=checkbox]").first().click();
  await expect.poll(() => chosen(page)).toBe(first - 1);
  await expect(group).toBeChecked({ indeterminate: true });
  await page.screenshot({ path: "test-results/group-tri-state.png" });
  // 半选状态再点一次补齐整组，个别例外被清除。
  await group.click();
  await expect.poll(() => chosen(page)).toBe(first);
  await expect(group).toBeChecked();
  await group.click();
  await expect.poll(() => chosen(page)).toBe(0);
  await expect(group).not.toBeChecked();
});

test("按住划过连续选择，空白处框选自动滚动续载", async ({ page }) => {
  const state = await timeline(page);
  await open(page);
  const tiles = page.locator("[data-asset] [aria-pressed]");
  await expect(tiles.nth(pageSize - 1)).toBeAttached();
  await page.getByLabel("缩略图大小").click();
  await page.getByText("缩略图 104px").click();
  // 密度变化会触发虚拟列表重新排版，等第六张进入第一行再读取坐标。
  await expect.poll(() => tiles.evaluateAll((items) =>
    items.length >= 6 && items[0].getBoundingClientRect().top === items[5].getBoundingClientRect().top
  )).toBe(true);
  await expect(page.getByText("缩略图 104px")).toBeHidden();
  // 按住左键划过一排照片，经过的每一项都被选中。
  const from = (await tiles.nth(0).boundingBox())!;
  const to = (await tiles.nth(5).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  await expect.poll(() => chosen(page)).toBe(6);
  await page.keyboard.press("Escape");
  // 从空白处拖出选择框，靠近底边持续滚动并继续加载后续分页。
  const spot = await blank(page);
  expect(spot).toBeTruthy();
  const before = await page
    .locator("[data-timeline]")
    .evaluate((el) => el.scrollTop);
  await page.mouse.move(spot!.x, spot!.y);
  await page.mouse.down();
  await page.mouse.move(spot!.x, spot!.y + 80, { steps: 6 });
  // 斜向拖出有宽度的框，靠近底边时持续滚动并继续加载后续分页。
  await page.mouse.move(spot!.x + 420, spot!.y + 120, { steps: 8 });
  const bottom = (page.viewportSize()?.height ?? 720) - 16;
  await page.mouse.move(spot!.x + 460, bottom, { steps: 12 });
  await expect(page.locator("[data-marquee]")).toBeVisible();
  // 手势保持在底边，自动滚动把后续分页也加载进来，选择数量随之增长。
  await expect.poll(() => state.pages).toBeGreaterThan(1);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: "test-results/marquee.png" });
  await expect
    .poll(
      async () =>
        await page.locator("[data-timeline]").evaluate((el) => el.scrollTop),
      { timeout: 10_000 },
    )
    .toBeGreaterThan(before);
  // 框过的区域留在选择里：滚动期间已经框进的照片不会因为滚出视口而掉出选择。
  const during = await chosen(page);
  await page.mouse.up();
  await expect(page.locator("[data-marquee]")).toHaveCount(0);
  const boxed = await chosen(page);
  expect(during).toBeGreaterThan(40);
  expect(boxed).toBeGreaterThanOrEqual(during);
  await page.locator("[data-timeline]").evaluate((el) => (el.scrollTop = 0));
  await expect(tiles.first()).toHaveAttribute("aria-pressed", "true");
});

test("全选只提交范围描述，批量动作由服务端解析", async ({ page }) => {
  const state = await timeline(page);
  await open(page);
  const tiles = page.locator("[data-asset] [aria-pressed]");
  await expect(tiles.nth(pageSize - 1)).toBeAttached();
  await page.keyboard.press("Meta+A");
  await expect(page.locator("[data-count]")).toHaveText(/已选 100000 项/);
  await page.getByRole("toolbar").getByText("删除").click();
  await page.getByRole("button", { name: "移入照片回收站" }).click();
  await expect.poll(() => state.posts.length).toBe(1);
  const post = state.posts[0];
  expect(post.action).toBe("trash");
  expect(post.count).toBe(100000);
  expect(post.snapshot).toBe("fixture");
  expect(post.selection).toEqual({ all: true });
  await expect(page.locator("[data-count]")).toHaveCount(0);
});
