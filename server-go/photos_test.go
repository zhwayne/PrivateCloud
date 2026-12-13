package cloud

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestBatchHistory(t *testing.T) {
	r, _, _ := newRoot(t)
	web := login(t, r)
	c := client{t, web.h, http.Header{}}
	login := c.call("POST", "device-sessions", M{"password": password, "label": "测试"}, 200)
	c.headers.Set("Authorization", "Bearer "+str(login["access_token"]))
	const batches = "backup-batches"
	raw, e := os.ReadFile("testdata/v1.json")
	check(e)
	fixture := decodeMap(string(raw))
	body := fixture["input"].(M)
	asset := body["assets"].([]any)[0].(M)
	resources := asset["resources"].([]any)
	asset["resources"] = resources[:1]
	c.call("POST", batches, body, 422)
	asset["resources"] = resources
	web.call("POST", batches, body, 403)
	var previous, assetID, cloudID string
	for version := 1; version <= 2; version++ {
		if version == 2 {
			body["collections"] = []M{{"kind": "album", "title": "手机相册", "local_id": "origin"}}
			body["members"] = []M{{"album": "origin", "asset": asset["local_id"]}}
			body["batch_id"] = "next"
			body["base_sequence"] = 1
			asset["version"] = 2
			res := resources[0].(M)
			res["sha256"] = digest("photo2")
			res["size"] = 6
		}
		report := c.call("POST", batches, body, 200)
		path := batches + "/" + str(report["id"])
		if version == 1 && one(r.db, "select manifest from batch")["manifest"] != fixture["manifest"] {
			t.Fatal("清单与冻结样本不一致")
		}
		if c.call("POST", batches, body, 200)["id"] != report["id"] {
			t.Fatal("批次重放错误")
		}
		c.call("POST", path+"/complete", M{}, 409)
		slots := report["slots"].([]any)
		if len(slots) != 3-version {
			t.Fatal("复用资源数错误")
		}
		for _, v := range slots {
			slot := v.(M)
			k := str(slot["id"])
			data := str(slot["resource_key"])
			if version == 2 {
				data += "2"
			}
			c.headers.Set("Idempotency-Key", k)
			upload := c.call("POST", path+"/slots/"+k, M{}, 200)
			up := "uploads/" + str(upload["id"])
			c.append(up, 0, data, 204)
			c.call("POST", up+"/complete", M{}, 200)
			web.call("GET", "asset-resources/"+k+"/content", nil, 404)
			if version == 1 && data == "photo" {
				previous = k
			}
		}
		result := c.call("POST", path+"/complete", M{}, 200)
		if result["coverage_complete"] != true || num(result["sequence"]) != int64(version) {
			t.Fatal(result)
		}
		list := web.call("GET", "assets", nil, 200)["items"].([]any)
		if len(list) != 1 {
			t.Fatal("时间轴重复")
		}
		assetID = str(list[0].(M)["id"])
		if version == 2 {
			src := web.call("GET", "albums?q=手机", nil, 200)["items"].([]any)[0].(M)
			web.headers.Set("If-Match", fmt.Sprint(src["revision"]))
			web.headers.Set("Idempotency-Key", key())
			cloudID = str(web.call("POST", "albums/"+str(src["id"])+"/copies", M{"title": "独立"}, 200)["id"])
			web.headers.Set("If-Match", "1")
			web.call("DELETE", "albums/"+cloudID+"/assets/"+assetID, nil, 200)
		}

	}
	if web.call("GET", "asset-resources/"+previous+"/content", nil, 200)["data"] != "photo" {
		t.Fatal("旧版资源丢失")
	}
	body["base_sequence"] = 2
	body["batch_id"] = "remove"
	body["access"] = "limited"
	asset["removed"] = true
	asset["resources"] = []any{}
	c.call("POST", batches, body, 422)
	body["access"] = "full"
	rep := c.call("POST", batches, body, 200)
	c.call("POST", batches+"/"+str(rep["id"])+"/complete", M{}, 200)
	if num(web.call("GET", "albums/"+cloudID, nil, 200)["asset_count"]) != 0 {
		t.Fatal("增量覆盖云端成员")
	}
	if num(web.call("GET", "assets/"+assetID, nil, 200)["removed"]) != 1 {
		t.Fatal("未保留来源移除标记")
	}
	if web.call("GET", "asset-resources/"+previous+"/content", nil, 200)["data"] != "photo" {
		t.Fatal("移除来源后删除了原件")
	}
	rev := num(web.call("GET", "assets/"+assetID, nil, 200)["revision"])
	for _, op := range []string{"trash", "restore", "trash", "purge"} {
		web.headers.Set("Idempotency-Key", key())
		web.call("POST", "photo-actions", M{"action": op, "items": []M{{"id": assetID, "revision": rev}}}, 200)
		rev++
	}
	if len(query(r.db, "select * from resource")) != 0 || len(query(r.db, "select * from blob")) != 0 {
		t.Fatal("实况资源残留")
	}
	body["batch_id"] = "again"
	body["base_sequence"] = 3
	asset["removed"] = false
	next := c.call("POST", batches, body, 200)
	c.call("POST", batches+"/"+str(next["id"])+"/complete", M{}, 200)
	web.call("GET", "assets/"+assetID, nil, 404)
	if len(c.call("GET", "backup-state?epoch=first", nil, 200)["excluded"].([]any)) != 1 {
		t.Fatal("遗漏删除标记")
	}
	audit(r.db)
}

func TestGuardrails(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	root := c.call("GET", "nodes", nil, 200)["root_id"]
	c.headers.Set("Idempotency-Key", "full")
	c.call("POST", "uploads", M{"parent_id": root, "name": "huge", "size": int64(1 << 62)}, 507)
	if find(r.db, "select id from upload") != nil {
		t.Fatal("空间不足仍创建了会话")
	}
	c.headers.Set("Origin", "http://invalid.example")
	c.call("DELETE", "sessions/current", nil, 403)
	c.headers.Set("Origin", origin)
	c.headers.Set("Authorization", "Bearer invalid")
	c.call("GET", "nodes", nil, 403)
	c.headers.Del("Authorization")
	exec(r.db, "insert into account values(?,?)", strings.Repeat("f", 32), "unusable")
	c.call("GET", "nodes/"+strings.Repeat("f", 32), nil, 404)
	for i := 0; i < 5; i++ {
		c.call("POST", "sessions", M{"password": fmt.Sprint(i)}, 401)
	}
	c.call("POST", "sessions", M{"password": password}, 429)
}

func TestAlbumCycleAndStaleRevision(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	c.headers.Set("Idempotency-Key", "parent")
	parent := str(c.call("POST", "album-folders", M{"title": "旅行"}, 200)["id"])
	c.headers.Set("Idempotency-Key", "child")
	child := str(c.call("POST", "album-folders", M{"title": "地点", "parent": parent}, 200)["id"])
	c.headers.Set("If-Match", "1")
	c.call("PATCH", "album-folders/"+parent, M{"title": "旅行", "parent": child}, 409)
	c.call("DELETE", "album-folders/"+parent, nil, 409)
	c.headers.Set("If-Match", "2")
	c.call("DELETE", "album-folders/"+child, nil, 412)
}

// 省略位置时应追加到末尾。客户端无法得知当前最大位置，固定传 0 会让成员争用同一位置，
// 相册顺序随随机 id 变化。
func TestAppendPosition(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	owner := str(one(r.db, "select id from account")["id"])
	for _, title := range []string{"甲", "乙"} {
		c.headers.Set("Idempotency-Key", "album-"+title)
		c.call("POST", "albums", M{"title": title}, 200)
	}
	rows := c.call("GET", "albums", nil, 200)["items"].([]any)
	if len(rows) != 2 || str(rows[0].(M)["title"]) != "甲" || num(rows[1].(M)["position"]) != 1 {
		t.Fatalf("新建相册未按创建顺序追加: %v", rows)
	}
	album := str(rows[0].(M)["id"])
	for i, name := range []string{"p1", "p2"} {
		if _, e := r.db.Exec("insert into asset(id,owner,source,local_id,kind,version,metadata,taken) values(?,?,?,?,?,1,'{}',?)", name, owner, "cloud:"+owner, name, "photo", "2026-01-0"+fmt.Sprint(i+1)+"T00:00:00Z"); e != nil {
			t.Fatal(e)
		}
		c.headers.Set("If-Match", fmt.Sprint(i+1))
		c.call("PUT", "albums/"+album+"/assets/"+name, M{}, 200)
	}
	list := c.call("GET", "assets?album="+album, nil, 200)["items"].([]any)
	if len(list) != 2 || str(list[0].(M)["id"]) != "p1" || str(list[1].(M)["id"]) != "p2" {
		t.Fatalf("相册成员顺序错误: %v", list)
	}
	// 显式位置仍然生效，修改顺序不需要重传其他成员。
	c.headers.Set("If-Match", "3")
	c.call("PUT", "albums/"+album+"/assets/p1", M{"position": 5}, 200)
	if num(one(r.db, "select position from member where album=? and asset='p1'", album)["position"]) != 5 {
		t.Fatal("显式位置被忽略")
	}
	c.headers.Set("If-Match", "4")
	c.call("PUT", "albums/"+album+"/assets/p1", M{"position": 2147483647}, 200)
	c.headers.Set("If-Match", "5")
	c.call("PUT", "albums/"+album+"/assets/p2", M{}, 409)
	c.call("PUT", "albums/"+album+"/assets/p1", M{"position": 5}, 200)
	// 只改标题时不传位置，必须保留原位置而不是归零。
	album = str(rows[1].(M)["id"])
	row := one(r.db, "select revision,position from collection where id=?", album)
	c.headers.Set("If-Match", fmt.Sprint(num(row["revision"])))
	renamed := c.call("PATCH", "albums/"+album, M{"title": "甲改"}, 200)
	if str(renamed["title"]) != "甲改" || num(renamed["position"]) != num(row["position"]) {
		t.Fatalf("改名改动了位置: %v", renamed)
	}
}

func TestMixedCollectionPositions(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	create := func(path, title string, body M, status int) M {
		c.headers.Set("Idempotency-Key", "mixed-"+title)
		body["title"] = title
		return c.call("POST", path, body, status)
	}
	create("albums", "乙", M{}, 200)
	folder := create("album-folders", "甲", M{}, 200)
	if num(folder["position"]) != 1 {
		t.Errorf("文件夹未追加到同层相册之后: %v", folder)
	}
	create("albums", "上限", M{"position": 2147483647}, 200)
	create("album-folders", "超限", M{}, 409)
	child := create("albums", "子相册", M{"parent": folder["id"]}, 200)
	if num(child["position"]) != 0 {
		t.Fatal("子层应独立计数")
	}
}

func TestCloudAlbumActions(t *testing.T) {
	r, path, sig := newRoot(t)
	c := login(t, r)
	owner := one(r.db, "select id from account")["id"]
	up := c.start("原件", "shared")
	c.append(up, 0, "shared", 204)
	c.call("POST", up+"/complete", M{}, 200)
	blob := strings.TrimPrefix(up, "uploads/")
	for _, id := range []string{"a", "b"} {
		exec(r.db, "insert into asset(id,owner,source,local_id,kind,version,metadata) values(?,?,'phone',?,'photo',1,'{}')", id, owner, id)
		exec(r.db, "insert into resource(id,asset,local_id,version,resource_key,role,name,media_type,position,size,digest,blob) values(?,?,?,1,'p','photo','p','image/jpeg',0,6,?,?)", id, id, id, digest("shared"), blob)
	}
	if len(c.call("GET", "assets?duplicates=1&source=phone&min_bytes=6", nil, 200)["items"].([]any)) != 2 {
		t.Fatal("未识别相同资源")
	}
	if len(c.call("GET", "assets?min_bytes=7", nil, 200)["items"].([]any)) != 0 {
		t.Fatal("大小过滤错误")
	}
	usage := c.call("GET", "photo-usage", nil, 200)["items"].([]any)[0].(M)
	if num(usage["bytes"]) != 12 || num(usage["assets"]) != 2 {
		t.Fatal(usage)
	}
	create := func(title string) string {
		c.headers.Set("Idempotency-Key", key())
		return str(c.call("POST", "albums", M{"title": title}, 200)["id"])
	}
	x, y := create("旅行"), create("日常")
	run := func(action, album string, rev int, items ...M) {
		c.headers.Set("Idempotency-Key", key())
		d := M{"action": action, "album": album, "revision": rev, "items": items}
		for range 2 {
			c.call("POST", "photo-actions", d, 200)
		}
	}
	a, b := M{"id": "a", "revision": 1}, M{"id": "b", "revision": 1}
	run("add", x, 1, a, b)
	run("add", y, 1, a)
	run("cover", x, 2, b)
	rollbackAlbums(r.db)
	exec(r.db, "update alembic_version set version_num='0008'")
	check(r.Close())
	check(Migrate(path, sig))
	db, e := OpenRoot(path, sig)
	check(e)
	defer db.Close()
	c.h = db.Handler(origin, "")
	run("cover", x, 3, b)
	detail := func() M { return c.call("GET", "albums/"+x, nil, 200) }
	if detail()["cover"] != "b" {
		t.Fatal(detail())
	}
	run("trash", "", 0, b)
	if detail()["cover"] != "a" || num(detail()["asset_count"]) != 1 {
		t.Fatal(detail())
	}
	b["revision"] = 2
	run("restore", "", 0, b)
	if detail()["cover"] != "b" {
		t.Fatal(detail())
	}
	run("remove", x, 6, a)
	if len(c.call("GET", "assets/a", nil, 200)["albums"].([]any)) != 1 {
		t.Fatal("关联错误")
	}
	c.headers.Set("If-Match", "2")
	c.call("DELETE", "albums/"+y, nil, 204)
	c.call("GET", "assets/a", nil, 200)
	run("trash", "", 0, a)
	a["revision"] = 2
	run("purge", "", 0, a)
	if c.call("GET", "asset-resources/b/content", nil, 200)["data"] != "shared" {
		t.Fatal("共享原件丢失")
	}
	audit(db.db)
}

func TestConcurrentPhotoActions(t *testing.T) {
	r, _, _ := newRoot(t)
	web := login(t, r)
	phone := client{t, web.h, http.Header{}}
	login := phone.call("POST", "device-sessions", M{"password": password, "label": "iPhone"}, 200)
	phone.headers.Set("Authorization", "Bearer "+str(login["access_token"]))
	makeAlbum := func(name string) string {
		web.headers.Set("Idempotency-Key", key())
		return str(web.call("POST", "albums", M{"title": name}, 200)["id"])
	}
	x, y := makeAlbum("甲"), makeAlbum("乙")
	owner := one(r.db, "select id from account")["id"]
	items := []M{}
	for _, id := range []string{"one", "two"} {
		exec(r.db, "insert into asset(id,owner,source,local_id,kind,version,metadata)values(?,?,'fixture',?,'photo',1,'{}')", id, owner, id)
		items = append(items, M{"id": id, "revision": 1})
	}
	status := make(chan int, 2)
	for _, c := range []client{web, phone} {
		go func() {
			req := httptest.NewRequest("POST", origin+"/api/v1/photo-actions", strings.NewReader(encode(M{"action": "add", "items": items, "album": x, "revision": 1})))
			req.Header = c.headers.Clone()
			req.Header.Set("Idempotency-Key", key())
			w := httptest.NewRecorder()
			c.h.ServeHTTP(w, req)
			status <- w.Code
		}()
	}
	a, b := <-status, <-status
	if !(a == 200 && b == 412 || a == 412 && b == 200) {
		t.Fatal(a, b)
	}
	phone.headers.Set("Idempotency-Key", key())
	phone.call("POST", "photo-actions", M{"action": "order", "items": items[1:], "position": 0, "album": x, "revision": 2}, 200)
	if str(web.call("GET", "assets?album="+x, nil, 200)["items"].([]any)[0].(M)["id"]) != "two" {
		t.Fatal("顺序冲突")
	}
	move := M{"action": "move", "items": items, "album": x, "revision": 3, "target": y, "target_revision": 1}
	items[1]["revision"] = 2
	web.headers.Set("Idempotency-Key", key())
	web.call("POST", "photo-actions", move, 412)
	if num(web.call("GET", "albums/"+y, nil, 200)["asset_count"]) != 0 {
		t.Fatal("批量操作未回滚")
	}
	items[1]["revision"] = 1
	web.call("POST", "photo-actions", move, 200)
	if num(phone.call("GET", "albums/"+y, nil, 200)["asset_count"]) != 2 || num(phone.call("GET", "albums/"+x, nil, 200)["asset_count"]) != 0 {
		t.Fatal("移动未生效")
	}
}

func TestAlbumStatsFolderAndCover(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	media := func(name, data string) string {
		c.headers.Set("Idempotency-Key", key())
		up := c.call("POST", "asset-uploads",
			M{"name": name, "size": len(data), "kind": "photo", "sha256": digest(data)}, 200)
		path := "uploads/" + str(up["id"])
		c.append(path, 0, data, 204)
		return str(c.call("POST", path+"/complete", M{}, 200)["asset_id"])
	}
	a, b := media("a.jpg", "aaaa"), media("b.jpg", "bbbbbb")
	create := func(path, title string, body M) M {
		c.headers.Set("Idempotency-Key", key())
		body["title"] = title
		return c.call("POST", path, body, 200)
	}
	folder := create("album-folders", "旅行", M{})
	x := create("albums", "京都", M{"parent": folder["id"]})
	if num(x["position"]) != 0 {
		t.Fatal("子层应独立计数")
	}
	action := func(name string, album M, items ...M) {
		c.headers.Set("Idempotency-Key", key())
		c.call("POST", "photo-actions",
			M{"action": name, "album": album["id"], "revision": album["revision"], "items": items}, 200)
	}
	action("add", x, M{"id": a, "revision": 1}, M{"id": b, "revision": 1})
	// 每项成员/封面操作都会推进相册版本，后续动作必须使用最新版本。
	detail := func() M { return c.call("GET", "albums/"+str(x["id"]), nil, 200) }
	row := detail()
	if num(row["asset_count"]) != 2 || num(row["video_count"]) != 0 || num(row["byte_count"]) != 10 {
		t.Fatalf("详情统计错误: %v", row)
	}
	action("cover", row, M{"id": b, "revision": 1})
	row = detail()
	if row["cover"] != b {
		t.Fatalf("封面未指定: %v", row)
	}
	// 指定封面临时进入回收站时回退到其他可预览成员，恢复后回到指定封面。
	action("trash", row, M{"id": b, "revision": 1})
	row = detail()
	if row["cover"] != a || num(row["asset_count"]) != 1 || num(row["byte_count"]) != 4 {
		t.Fatalf("封面未回退: %v", row)
	}
	// 永久删除指定封面成员：封面外键级联清理，并推进相册版本。
	action("purge", row, M{"id": b, "revision": 2})
	row = detail()
	if row["cover"] != a || num(row["asset_count"]) != 1 || num(row["revision"]) != 5 {
		t.Fatalf("清除成员后相册未更新: %v", row)
	}
	if len(query(r.db, "select 1 from album_cover where album=?", x["id"])) != 0 {
		t.Fatal("已清除成员的封面未级联删除")
	}
	c.call("GET", "assets/"+b, nil, 404)
	if len(query(r.db, "select 1 from resource where asset=?", b)) != 0 {
		t.Fatal("已清除资产仍保留资源")
	}
	// 搜索按标题匹配相册与文件夹。
	found := c.call("GET", "albums?q=京都", nil, 200)["items"].([]any)
	if len(found) != 1 || str(found[0].(M)["id"]) != str(x["id"]) {
		t.Fatalf("相册搜索错误: %v", found)
	}
	found = c.call("GET", "album-folders?q=旅", nil, 200)["items"].([]any)
	if len(found) != 1 {
		t.Fatalf("文件夹搜索错误: %v", found)
	}
	// 非空文件夹拒绝删除，必须先移走或删除子项；删除相册不影响照片资产。
	c.headers.Set("If-Match", fmt.Sprint(folder["revision"]))
	c.call("DELETE", "album-folders/"+str(folder["id"]), nil, 409)
	c.headers.Set("If-Match", fmt.Sprint(row["revision"]))
	moved := c.call("PATCH", "albums/"+str(x["id"]), M{"title": "京都", "parent": nil}, 200)
	if moved["parent"] != nil || moved["title"] != "京都" {
		t.Fatalf("移动到顶层失败: %v", moved)
	}
	// 移回顶层会把相册插到原位置并顺延冲突项，文件夹版本也随之推进。
	folderRev := one(r.db, "select revision from collection where id=?", folder["id"])["revision"]
	c.headers.Set("If-Match", fmt.Sprint(folderRev))
	c.call("DELETE", "album-folders/"+str(folder["id"]), nil, 204)
	if c.call("GET", "assets/"+a, nil, 200)["id"] != a {
		t.Fatal("删除文件夹不应删除照片")
	}
	// 相册不能作为文件夹的父级。
	c.headers.Set("If-Match", fmt.Sprint(moved["revision"]))
	c.call("PATCH", "album-folders/"+str(x["id"]), M{"title": "京都", "parent": x["id"]}, 404)
	audit(r.db)
}

// 永久删除前必须核对尚未发布的同源资源槽，避免清除后批次再发布出无原件的资产。
func TestPurgeWaitsForPendingBatch(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	owner := str(one(r.db, "select id from account")["id"])
	c.headers.Set("Idempotency-Key", key())
	up := c.call("POST", "asset-uploads",
		M{"name": "待清除", "size": 7, "kind": "photo", "sha256": digest("payload")}, 200)
	path := "uploads/" + str(up["id"])
	c.append(path, 0, "payload", 204)
	gone := str(c.call("POST", path+"/complete", M{}, 200)["asset_id"])
	// 改为设备来源以匹配未发布批次的本地标识。
	exec(r.db, "update asset set source='device:epoch',local_id='L' where id=?", gone)
	exec(r.db, "insert into batch(id,owner,device,epoch,client_id,manifest) values('b1',?,'device','epoch','c1','{}')", owner)
	exec(r.db, "insert into resource(id,batch,local_id,version,resource_key,role,name,media_type,position,size,digest) values('r2','b1','L',2,'p','photo','p','image/jpeg',0,7,?)", digest("changed"))
	c.headers.Set("Idempotency-Key", key())
	c.call("POST", "photo-actions", M{"action": "trash", "items": []M{{"id": gone, "revision": 1}}}, 200)
	// 失败事务回滚，资产版本保持回收站时的 2，修正引用后可用同一版本重试。
	c.headers.Set("Idempotency-Key", key())
	c.call("POST", "photo-actions", M{"action": "purge", "items": []M{{"id": gone, "revision": 2}}}, 409)
	exec(r.db, "delete from resource where id='r2'")
	c.headers.Set("Idempotency-Key", key())
	c.call("POST", "photo-actions", M{"action": "purge", "items": []M{{"id": gone, "revision": 2}}}, 200)
	if len(query(r.db, "select 1 from blob")) != 0 {
		t.Fatal("无其他引用时未清理物理资源")
	}
	audit(r.db)
}

// 多层文件夹移动只改变父级与同层顺序，不移动相册成员，也不允许形成环。
func TestDeepFolderMove(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	create := func(path, title string, parent string) M {
		c.headers.Set("Idempotency-Key", key())
		body := M{"title": title}
		if parent != "" {
			body["parent"] = parent
		}
		return c.call("POST", path, body, 200)
	}
	f1 := create("album-folders", "一级", "")
	f2 := create("album-folders", "二级", str(f1["id"]))
	f3 := create("album-folders", "三级", str(f2["id"]))
	f4 := create("album-folders", "四级", str(f3["id"]))
	album := create("albums", "深处相册", str(f4["id"]))
	c.headers.Set("Idempotency-Key", key())
	up := c.call("POST", "asset-uploads",
		M{"name": "deep.jpg", "size": 4, "kind": "photo", "sha256": digest("deep")}, 200)
	path := "uploads/" + str(up["id"])
	c.append(path, 0, "deep", 204)
	asset := str(c.call("POST", path+"/complete", M{}, 200)["asset_id"])
	c.headers.Set("If-Match", fmt.Sprint(f3["revision"]))
	c.call("PATCH", "album-folders/"+str(f3["id"]), M{"title": "三级", "parent": nil}, 200)
	c.headers.Set("If-Match", fmt.Sprint(f4["revision"]))
	c.call("PATCH", "album-folders/"+str(f4["id"]), M{"title": "四级", "parent": f1["id"]}, 200)
	if str(one(r.db, "select parent from collection where id=?", f4["id"])["parent"]) != str(f1["id"]) {
		t.Fatal("文件夹移动未生效")
	}
	// 把祖先移入其后代必须拒绝，且事务回滚保持原父级。
	f1rev := one(r.db, "select revision from collection where id=?", f1["id"])["revision"]
	c.headers.Set("If-Match", fmt.Sprint(f1rev))
	c.call("PATCH", "album-folders/"+str(f1["id"]), M{"title": "一级", "parent": f4["id"]}, 409)
	if str(one(r.db, "select parent from collection where id=?", f1["id"])["parent"]) != "" {
		t.Fatal("循环引用失败后父级被修改")
	}
	rev := num(one(r.db, "select revision from collection where id=?", album["id"])["revision"])
	c.headers.Set("If-Match", fmt.Sprint(rev))
	c.call("PUT", "albums/"+str(album["id"])+"/assets/"+asset, M{}, 200)
	row := c.call("GET", "albums/"+str(album["id"]), nil, 200)
	if num(row["asset_count"]) != 1 || str(row["parent"]) != str(f4["id"]) {
		t.Fatalf("移动文件夹改变了相册成员或父级: %v", row)
	}
	audit(r.db)
}

func TestDirectMedia(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	for _, kind := range []string{"photo", "video"} {
		c.headers.Set("Idempotency-Key", key())
		d := M{"name": kind, "size": len(kind), "sha256": digest(kind), "kind": kind}
		up := c.call("POST", "asset-uploads", d, 200)
		path := "uploads/" + str(up["id"])
		c.append(path, 0, kind, 204)
		result := c.call("POST", path+"/complete", M{}, 200)
		if c.call("POST", path+"/complete", M{}, 200)["asset_id"] != result["asset_id"] {
			t.Fatal("重复发布")
		}
		id := str(result["asset_id"])
		c.headers.Set("If-Match", "1")
		c.call("PATCH", "assets/"+id, M{"metadata": M{"taken": nil}}, 422)
		c.call("PATCH", "assets/"+id, M{"caption": "说明"}, 200)
		detail := c.call("GET", "assets/"+id, nil, 200)
		if detail["caption"] != "说明" || detail["kind"] != kind {
			t.Fatal(detail)
		}
		path = "asset-resources/" + str(detail["resources"].([]any)[0].(M)["id"]) + "/content"
		if c.call("GET", path, nil, 200)["data"] != kind {
			t.Fatal("说明改变原件")
		}
		for i, action := range []string{"trash", "purge"} {
			c.headers.Set("Idempotency-Key", key())
			c.call("POST", "photo-actions", M{"action": action, "items": []M{{"id": id, "revision": i + 2}}}, 200)
			c.call("GET", path, nil, 404)
		}
	}
	audit(r.db)
}

func TestLibrarySearch(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	owner := one(r.db, "select id from account")["id"]
	_, err := r.db.Exec(`with recursive n(i) as (select 1 union all select i+1 from n where i<100000)
 insert into asset(id,owner,source,local_id,kind,version,metadata,taken,caption)
 select printf('%06d',i),?,'fixture',i,case when i%2=0 then 'video' else 'photo' end,1,'{}',strftime('%Y-%m-%dT%H:%M:%S+00:00','2020-01-01','+'||i||' hours'),'Trip%' from n`, owner)
	if err != nil {
		t.Fatal(err)
	}
	for _, cursor := range []string{"", "010000"} {
		start := time.Now()
		rows := c.call("GET", "assets?limit=90&cursor="+cursor, nil, 200)["items"].([]any)
		t.Logf("100000 项，游标 %q，90 项含 HTTP 编解码 %v", cursor, time.Since(start))
		if len(rows) != 90 || cursor != "" && rows[0].(M)["id"] != "009999" {
			t.Fatal("深分页错位")
		}
	}
	path := "assets?kind=video&from=2020-01-01T02:00:00Z&until=2020-01-01T06:00:00Z&sort=asc&limit=1&unfiled=1&q=trip%25"
	a := c.call("GET", path, nil, 200)
	if a["next_cursor"] != "000002" {
		t.Fatal(a)
	}
	b := c.call("GET", path+"&cursor=000002", nil, 200)
	if b["next_cursor"] != nil || b["items"].([]any)[0].(M)["id"] != "000004" {
		t.Fatal(b)
	}
	c.call("GET", path+"&cursor=000003", nil, 409)
	c.call("GET", "assets?kind=other", nil, 422)
	c.call("GET", "assets?from=bad", nil, 422)
}

func TestOrganizationState(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	owner := one(r.db, "select id from account")["id"]
	exec(r.db, "insert into asset(id,owner,source,local_id,kind,version,metadata,taken,favorite) values('p',?,'fixture','p','photo',1,'{}','2025-01-01T00:00:00+00:00',1)", owner)
	c.headers.Set("Idempotency-Key", key())
	album := str(c.call("POST", "albums", M{"title": "相册"}, 200)["id"])
	exec(r.db, "insert into member values(?,'p',0)", album)
	apply := func(action string, revision int) {
		c.headers.Set("Idempotency-Key", key())
		c.call("POST", "photo-actions", M{"action": action, "items": []M{{"id": "p", "revision": revision}}, "taken": "2026-01-01T08:00:00+08:00"}, 200)
	}
	count := func(params string, want int) {
		t.Helper()
		if n := len(c.call("GET", "assets?"+params, nil, 200)["items"].([]any)); n != want {
			t.Fatalf("%s: %d", params, n)
		}
	}
	create := M{"action": "create_album", "title": "整理", "items": []M{{"id": "p", "revision": 2}}}
	c.headers.Set("Idempotency-Key", key())
	c.call("POST", "photo-actions", create, 412)
	if num(one(r.db, "select count(*) n from collection where title='整理'")["n"]) != 0 {
		t.Fatal("失败遗留空相册")
	}
	create["items"] = []M{{"id": "p", "revision": 1}}
	c.headers.Set("Idempotency-Key", key())
	result := c.call("POST", "photo-actions", create, 200)
	if c.call("POST", "photo-actions", create, 200)["album"] != result["album"] {
		t.Fatal("幂等重试创建重复相册")
	}
	count("album="+str(result["album"]), 1)
	count("subtype=screenshot", 0)
	exec(r.db, `update asset set metadata='{"screenshot":true,"width":4000,"height":3000,"latitude":30.1,"longitude":179.98}' where id='p'`)
	count("subtype=screenshot&min_pixels=12000000&near=30.11,-179.99", 1)
	count("near=31,179.98", 0)
	count("min_pixels=12000001", 0)
	c.call("GET", "assets?near=NaN,0", nil, 422)
	apply("set_taken", 1)
	count("from=2026-01-01T00:00:00Z", 1)
	apply("archive", 2)
	count("", 0)
	count("album="+album, 1)
	count("favorite=1", 1)
	apply("hide", 3)
	count("hidden=1", 1)
	count("album="+album, 0)
	count("archived=1", 0)
	if num(c.call("GET", "albums/"+album, nil, 200)["asset_count"]) != 0 {
		t.Fatal("隐藏项计数泄漏")
	}
	apply("trash", 4)
	count("trash=1", 1)
	apply("restore", 5)
	count("hidden=1", 1)
	apply("unhide", 6)
	count("archived=1", 1)
	count("album="+album, 1)
	apply("unarchive", 7)
	apply("reset_taken", 8)
	count("from=2026-01-01T00:00:00Z", 0)
	count("favorite=1", 1)
}

func TestUpgradeVisibility(t *testing.T) {
	r, path, sig := newRoot(t)
	c := login(t, r)
	up := c.start("fixture.png", "shared")
	c.append(up, 0, "shared", 204)
	c.call("POST", up+"/complete", M{}, 200)
	owner := one(r.db, "select id from account")["id"]
	blob := strings.TrimPrefix(up, "uploads/")
	exec(r.db, "drop table preview_variant; drop index library_visible; alter table asset drop column adjusted_taken; alter table asset drop column hidden; alter table asset drop column archived; update alembic_version set version_num='0009'")
	exec(r.db, "insert into asset(id,owner,source,local_id,kind,version,metadata,caption,trashed) values('a',?,'fixture','a','photo',1,'{}','保留',123)", owner)
	exec(r.db, "insert into resource(id,asset,local_id,version,resource_key,role,name,media_type,position,size,digest,blob) values('p','a','a',1,'p','photo','p','image/jpeg',0,6,?,?)", digest("shared"), blob)
	check(r.Close())
	check(Migrate(path, sig))
	db, e := OpenRoot(path, sig)
	check(e)
	defer db.Close()
	row := one(db.db, "select * from asset where id='a'")
	if row["caption"] != "保留" || num(row["trashed"]) != 123 || row["adjusted_taken"] != nil || num(row["hidden"]) != 0 || num(row["archived"]) != 0 {
		t.Fatal(row)
	}
}
