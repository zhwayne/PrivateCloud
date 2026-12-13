package cloud

import (
	"archive/zip"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 夹具用与库里相同的文本格式写入拍摄时间，才能验证顺序键区间与索引一致。
// 逐批生成时间戳，避免依赖 SQLite 日期函数对格式与优先级的细节。
func seedTimeline(t *testing.T, r *Root, n int) string {
	t.Helper()
	owner := one(r.db, "select id from account")["id"]
	start := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	for base := 0; base < n; base += 500 {
		end := min(base+500, n)
		var q strings.Builder
		var args []any
		q.WriteString("insert into asset(id,owner,source,local_id,kind,version,metadata,taken) values")
		for i := base + 1; i <= end; i++ {
			if i > base+1 {
				q.WriteString(",")
			}
			q.WriteString("(?,?,'sample',?,'photo',1,'{}',?)")
			args = append(args, fmt.Sprintf("%05d", i), owner, i, iso(start.AddDate(0, 0, i), "-07:00"))
		}
		exec(r.db, q.String(), args...)
	}
	exec(r.db, "insert into account values('other','test')")
	exec(r.db, "insert into asset(id,owner,source,local_id,kind,version,metadata,taken) values('private','other','other','p','photo',1,'{}','2021-06-01T00:00:00-07:00')")
	return str(owner)
}

func atom(v any) string { return url.QueryEscape(encode(v)) }

func TestSelectionExportRejectsTrash(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	seedTimeline(t, r, 3)
	exec(r.db, "update asset set trashed=unixepoch() where id='00001'")
	// 回收站原件必须先恢复才能下载；导出接口不能成为绕过恢复的通道。
	c.call("GET", "photo-selection/export?trash=1&sel="+atom(M{"all": true}), nil, 422)
}

func TestSelectionAcrossPages(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	owner := seedTimeline(t, r, 1205)
	// 列表带顺序键，客户端据此表达范围，不需要提前加载中间资产。
	first := c.call("GET", "assets?limit=1", nil, 200)["items"].([]any)[0].(M)
	top := str(first["order_key"])
	exec(r.db, "update asset set revision=revision+1 where id='private'")
	second := c.call("GET", "assets?limit=1", nil, 200)["items"].([]any)[0].(M)
	if str(second["order_key"]) != top || second["id"] != "01205" {
		t.Fatal(second)
	}
	// 跳转直接定位到目标日期，不必逐页加载。
	// 库里按 UTC 文本存储，跳转键必须与列表给出的顺序键格式一致。
	jumpKey := iso(time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC), "-07:00")
	jump := c.call("GET", "assets?limit=1&seek="+url.QueryEscape(jumpKey), nil, 200)["items"].([]any)[0].(M)
	if str(jump["id"]) != "00366" || str(jump["order_key"]) != jumpKey {
		t.Fatal(jump)
	}
	lo := str(jump["order_key"])
	body := M{"plus": []M{{"lo": lo, "hi": top}}}
	preview := c.call("GET", "photo-selection?sel="+atom(body), nil, 200)
	want := num(one(r.db, "select count(*) n from asset where owner=? and taken>=? and taken<=?", owner, lo, top)["n"])
	if num(preview["count"]) != want || want != 840 {
		t.Fatal(preview, want)
	}
	c.headers.Set("Idempotency-Key", key())
	c.call("POST", "photo-selection?sel="+atom(body), M{"action": "trash", "count": want, "snapshot": preview["snapshot"], "selection": body}, 200)
	if num(one(r.db, "select count(*) n from asset where owner=? and trashed>0", owner)["n"]) != want {
		t.Fatal("范围删除数量错误")
	}
	if num(one(r.db, "select count(*) n from asset where owner=? and trashed=0 and taken<?", owner, lo)["n"]) != 1205-want {
		t.Fatal("越界删除")
	}
	if num(one(r.db, "select count(*) n from asset where owner='other' and trashed=0")["n"]) != 1 {
		t.Fatal("跨越账户删除")
	}
}

// 没有拍摄时间的资产顺序键是空串，排在倒序末尾；一次点中两张这类照片就形成空键区间。
// 服务端必须按同一语义解析：空串是有效的键，不是「没有条件」或非法参数。
func TestSelectionUnknownTime(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	owner := seedTimeline(t, r, 3)
	for _, id := range []string{"u1", "u2"} {
		exec(r.db, "insert into asset(id,owner,source,local_id,kind,version,metadata) values(?,?,'sample',?,'photo',1,'{}')", id, owner, id)
	}
	body := M{"plus": []M{{"lo": "", "hi": ""}}}
	preview := c.call("GET", "photo-selection?sel="+atom(body), nil, 200)
	if num(preview["count"]) != 2 {
		t.Fatal(preview)
	}
	// 空键小于任何时间文本，[空串, 最新键] 正好覆盖作用域内全部照片。
	top := str(c.call("GET", "assets?limit=1", nil, 200)["items"].([]any)[0].(M)["order_key"])
	if num(c.call("GET", "photo-selection?sel="+atom(M{"plus": []M{{"lo": "", "hi": top}}}), nil, 200)["count"]) != 5 {
		t.Fatal("空键区间未覆盖未知时间资产")
	}
	c.headers.Set("Idempotency-Key", key())
	c.call("POST", "photo-selection?sel="+atom(body), M{"action": "trash", "count": 2, "snapshot": preview["snapshot"], "selection": body}, 200)
	if num(one(r.db, "select count(*) n from asset where owner=? and trashed>0", owner)["n"]) != 2 ||
		num(one(r.db, "select count(*) n from asset where owner=? and trashed=0", owner)["n"]) != 3 {
		t.Fatal("空键删除范围错误")
	}
}

func TestSelectionTerms(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	seedTimeline(t, r, 400)
	c.headers.Set("Idempotency-Key", key())
	album := str(c.call("POST", "albums", M{"title": "范围"}, 200)["id"])
	day := func(offset int) (int64, int64) {
		start := time.Date(2021, 2, 1, 0, 0, 0, 0, time.UTC).AddDate(0, 0, offset)
		return start.Unix(), start.Add(24 * time.Hour).Unix()
	}
	from, to := day(0)
	at := M{"plus": []M{{"from": from, "to": to}}}
	if num(c.call("GET", "photo-selection?sel="+atom(at), nil, 200)["count"]) != 1 {
		t.Fatal("日期区间应只命中一天")
	}
	// 全选后排除日期区间，结果等于总集减去该区间。
	all := num(c.call("GET", "photo-selection", nil, 200)["count"])
	minus := c.call("GET", "photo-selection?sel="+atom(M{"all": true, "minus": []M{{"from": from, "to": to}}}), nil, 200)
	if num(minus["count"]) != all-1 {
		t.Fatal(minus, all)
	}
	// 单资产、键区间与日期区间可以组合；重复条件不会放大结果。
	first := c.call("GET", "assets?limit=1", nil, 200)["items"].([]any)[0].(M)
	combo := M{"plus": []M{{"id": str(first["id"])}, {"from": from, "to": to}}}
	if num(c.call("GET", "photo-selection?sel="+atom(combo), nil, 200)["count"]) != 2 {
		t.Fatal("组合条件错误")
	}
	// 加入、收藏、隐藏、归档都按同一选择执行。归档和隐藏会改变默认列表范围，
	// 因此每一步都在它真实生效的作用域里解析，与界面行为一致。
	apply := func(scope, action string, extra M) {
		path := "photo-selection?sel=" + atom(at) + scope
		preview := c.call("GET", path, nil, 200)
		c.headers.Set("Idempotency-Key", key())
		body := M{"action": action, "count": preview["count"], "snapshot": preview["snapshot"], "selection": at}
		for k, v := range extra {
			body[k] = v
		}
		c.call("POST", path, body, 200)
	}
	apply("", "add", M{"target": album, "target_revision": 1})
	apply("", "favorite", nil)
	apply("", "archive", nil)
	apply("&archived=1", "hide", nil)
	if num(one(r.db, "select count(*) n from member where album=?", album)["n"]) != 1 {
		t.Fatal("批量加入相册")
	}
	if num(one(r.db, "select count(*) n from asset where favorite=1")["n"]) != 1 ||
		num(one(r.db, "select count(*) n from asset where archived=1")["n"]) != 1 ||
		num(one(r.db, "select count(*) n from asset where hidden=1")["n"]) != 1 {
		t.Fatal("批量状态未生效")
	}
	// 从相册移除沿用同一选择，资产本身保留；隐藏只影响列表，先恢复可见以便按相册解析。
	exec(r.db, "update asset set hidden=0")
	c.headers.Set("Idempotency-Key", key())
	preview := c.call("GET", "photo-selection?album="+album, nil, 200)
	c.call("POST", "photo-selection?album="+album, M{"action": "remove", "count": preview["count"], "snapshot": preview["snapshot"]}, 200)
	if num(one(r.db, "select count(*) n from member where album=?", album)["n"]) != 0 {
		t.Fatal("批量移出相册")
	}
	exec(r.db, "update asset set trashed=unixepoch() where id=?", str(first["id"]))
	c.headers.Set("Idempotency-Key", key())
	trash := c.call("GET", "photo-selection?trash=1", nil, 200)
	c.call("POST", "photo-selection?trash=1", M{"action": "purge", "count": trash["count"], "snapshot": trash["snapshot"]}, 200)
	if num(one(r.db, "select count(*) n from asset where trashed<0")["n"]) != 1 {
		t.Fatal("永久删除未生效")
	}
}

func TestSelectionGuards(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	seedTimeline(t, r, 120)
	all := c.call("GET", "photo-selection", nil, 200)
	// 数量和版本合计完全相同的替换也必须拦截。
	exec(r.db, "update asset set id='replacement' where id='00006'")
	c.headers.Set("Idempotency-Key", key())
	c.call("POST", "photo-selection", M{"action": "trash", "count": all["count"], "snapshot": all["snapshot"]}, 412)
	all = c.call("GET", "photo-selection", nil, 200)
	exec(r.db, "update asset set revision=revision+1 where id='00007'")
	c.headers.Set("Idempotency-Key", key())
	c.call("POST", "photo-selection", M{"action": "trash", "count": all["count"], "snapshot": all["snapshot"]}, 412)
	fresh := c.call("GET", "photo-selection", nil, 200)
	c.headers.Set("Idempotency-Key", key())
	c.call("POST", "photo-selection", M{"action": "trash", "count": num(fresh["count"]) + 1, "snapshot": fresh["snapshot"]}, 412)
	if num(one(r.db, "select count(*) n from asset where trashed>0")["n"]) != 0 {
		t.Fatal("冲突后仍执行")
	}
	// 回收站以外的范围不能永久删除，回收站内也不能软删除。
	c.headers.Set("Idempotency-Key", key())
	c.call("POST", "photo-selection", M{"action": "purge", "count": fresh["count"], "snapshot": fresh["snapshot"]}, 422)
	c.headers.Set("Idempotency-Key", key())
	c.call("POST", "photo-selection?trash=1", M{"action": "trash", "count": 1, "snapshot": fresh["snapshot"]}, 422)
	for _, bad := range []string{
		"photo-selection?sel=" + atom(M{"plus": []M{{"lo": "b", "hi": "a"}}}),
		"photo-selection?sel=" + atom(M{"plus": []M{{"id": "x", "lo": "a", "hi": "b"}}}),
		"photo-selection?sel=" + atom(M{"all": true, "plus": []M{{"from": 1, "to": 1}}}),
		"photo-selection?cursor=x",
		"photo-selection?kind=photo&kind=video",
		"photo-selection?limit=1",
	} {
		c.call("GET", bad, nil, 422)
	}
}

// 旧客户端只提交作用域与排除项，等价于「全选后剔除这些资产」。
// 它们没有 selection 字段，也拿不到逐项 ID 列表，因此必须走同一条服务端解析路径。
func TestSelectionLegacyExclude(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	seedTimeline(t, r, 30)
	all := c.call("GET", "photo-selection", nil, 200)
	if num(all["count"]) != 30 {
		t.Fatal(all)
	}
	c.headers.Set("Idempotency-Key", key())
	done := c.call("POST", "photo-selection", M{
		"action":   "trash",
		"count":    28,
		"snapshot": all["snapshot"],
		"exclude":  []string{"00001", "00002"},
	}, 200)
	if num(done["count"]) != 28 {
		t.Fatal(done)
	}
	// 被排除项与范围外账户都不能被这条全选路径扫到。
	if num(one(r.db, "select count(*) n from asset where trashed>0")["n"]) != 28 ||
		num(one(r.db, "select count(*) n from asset where id in ('00001','00002') and trashed>0")["n"]) != 0 ||
		num(one(r.db, "select count(*) n from asset where owner='other' and trashed=0")["n"]) != 1 {
		t.Fatal("旧版排除项作用域错误")
	}
	// 排除项仍然要严格校验，不能借空串或超长 ID 放大范围。
	c.headers.Set("Idempotency-Key", key())
	c.call("POST", "photo-selection", M{"action": "trash", "count": 28, "snapshot": all["snapshot"], "exclude": []string{""}}, 422)
}

func TestSelectionExport(t *testing.T) {
	r, dir, _ := newRoot(t)
	c := login(t, r)
	seedTimeline(t, r, 20)
	owner := str(one(r.db, "select id from account")["id"])
	// 为两项附加可下载的原件，其余仅用于统计。
	for i, name := range []string{"a.jpg", "b.jpg"} {
		asset, blob, res := fmt.Sprintf("%05d", i+1), key(), key()
		if e := os.MkdirAll(filepath.Join(dir, "objects", blob[:2]), 0o700); e != nil {
			t.Fatal(e)
		}
		if e := os.WriteFile(filepath.Join(dir, "objects", blob[:2], blob), []byte("photo"+name), 0o600); e != nil {
			t.Fatal(e)
		}
		exec(r.db, "insert into upload(id,owner,target,size,offset,digest,expires,state) values(?,?,'',9,9,'x',0,'completed')", blob, owner)
		exec(r.db, "insert into blob(id,size,digest,state) values(?,9,'x','ready')", blob)
		exec(r.db, "insert into resource(id,asset,local_id,version,resource_key,role,name,media_type,position,size,digest,blob) values(?,?,'r',1,?, 'photo',?,'image/jpeg',0,9,'x',?)", res, asset, key(), name, blob)
	}
	raw := str(c.call("GET", "photo-selection/export", nil, 200)["data"])
	zr, e := zip.NewReader(strings.NewReader(raw), int64(len(raw)))
	if e != nil {
		t.Fatal(e)
	}
	if len(zr.File) != 2 || zr.File[0].Name != "a.jpg" {
		t.Fatal(len(zr.File))
	}
	f, e := zr.File[1].Open()
	if e != nil {
		t.Fatal(e)
	}
	data, _ := io.ReadAll(f)
	if string(data) != "photob.jpg" {
		t.Fatal(string(data))
	}
}

// 显式运行大库负载，避免每次普通回归都在竞态检测下重写十万行。
func TestSelectionScale(t *testing.T) {
	if os.Getenv("PC_SELECTION_SCALE") != "1" {
		t.Skip("PC_SELECTION_SCALE=1 运行十万项全选测试")
	}
	for _, size := range []int{10000, 50000, 100000} {
		t.Run(fmt.Sprint(size), func(t *testing.T) {
			r, _, _ := newRoot(t)
			c := login(t, r)
			seedTimeline(t, r, size)
			for _, step := range []struct {
				path, action string
			}{
				{"photo-selection", "trash"},
				{"photo-selection?trash=1", "restore"},
			} {
				start := time.Now()
				preview := c.call("GET", step.path, nil, 200)
				if num(preview["count"]) != int64(size) {
					t.Fatal(preview)
				}
				stat := time.Since(start)
				c.headers.Set("Idempotency-Key", key())
				result := c.call("POST", step.path, M{"action": step.action, "count": size, "exclude": []string{}, "snapshot": preview["snapshot"]}, 200)
				if num(result["count"]) != int64(size) {
					t.Fatal(result)
				}
				t.Logf("%s，统计 %v，提交 %v", step.action, stat, time.Since(start)-stat)
			}
			// 回收站清空同样按声明式范围执行，不逐条回源。
			c.headers.Set("Idempotency-Key", key())
			trash := c.call("GET", "photo-selection?trash=1", nil, 200)
			c.call("POST", "photo-selection?trash=1", M{"action": "trash", "count": 1, "snapshot": trash["snapshot"]}, 422)
		})
	}
}

func TestSelectionTiedTime(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	owner := seedTimeline(t, r, 1500)
	exec(r.db, "update asset set taken=null where owner=?", owner)
	s := M{"plus": []M{{"lo": "!00002", "hi": "!00005"}}}
	if num(c.call("GET", "photo-selection?precise=1&sel="+atom(s), nil, 200)["count"]) != 4 {
		t.Fatal("同秒范围越界")
	}
	var ids []M
	for i := 1; i <= 1500; i++ {
		ids = append(ids, M{"id": fmt.Sprintf("%05d", i)})
	}
	s = M{"plus": ids}
	if num(c.call("GET", "photo-selection?sel="+atom(s), nil, 200)["count"]) != 1500 {
		t.Fatal("框选数量错误")
	}
}

func TestDriveExport(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	root := str(c.call("GET", "nodes", nil, 200)["root_id"])
	x := uploadInto(t, c, root, "x.txt", "aaa")
	y := uploadInto(t, c, root, "y.txt", "bbb")
	url := "node-export?id=" + x + "&id=" + y
	raw := str(c.call("GET", url, nil, 200)["data"])
	reader, err := zip.NewReader(strings.NewReader(raw), int64(len(raw)))
	check(err)
	if len(reader.File) != 2 || reader.File[0].Name != "x.txt" || reader.File[1].Name != "y.txt" {
		t.Fatal("打包不完整")
	}
	exec(r.db, "update node set trashed=unixepoch() where id=?", y)
	c.call("GET", url, nil, 404)
}

func TestSelectionCreateAndInvert(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	seedTimeline(t, r, 1001)
	s := M{"plus": []M{{"lo": "", "hi": "z"}}, "minus": []M{{"id": "00002"}}, "inverted": true}
	if num(c.call("GET", "photo-selection?sel="+atom(s), nil, 200)["count"]) != 1 {
		t.Fatal("反选不正确")
	}
	stats := c.call("GET", "photo-selection", nil, 200)
	c.headers.Set("Idempotency-Key", key())
	result := c.call("POST", "photo-selection", M{"action": "create_album", "title": "全部", "count": 1001, "snapshot": stats["snapshot"]}, 200)
	if num(c.call("GET", "albums/"+str(result["album"]), nil, 200)["asset_count"]) != 1001 {
		t.Fatal("建册不完整")
	}
}

func TestSelectionTaken(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	owner := seedTimeline(t, r, 550)
	for _, action := range []string{"set_taken", "reset_taken"} {
		stats := c.call("GET", "photo-selection", nil, 200)
		c.headers.Set("Idempotency-Key", key())
		c.call("POST", "photo-selection", M{"action": action, "count": 550, "snapshot": stats["snapshot"], "taken": "2024-04-02T12:00:00Z"}, 200)
		count := num(one(r.db, "select count(*) n from asset where owner=? and adjusted_taken is not null", owner)["n"])
		if (action == "set_taken" && count != 550) || (action == "reset_taken" && count != 0) {
			t.Fatal(count)
		}
	}
}
