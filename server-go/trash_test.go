package cloud

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 上传到指定目录，返回节点 ID。
func uploadInto(t *testing.T, c client, parent, name, data string) string {
	t.Helper()
	c.headers.Set("Idempotency-Key", key())
	body := M{"parent_id": parent, "name": name, "size": len(data), "sha256": digest(data)}
	path := "uploads/" + str(c.call("POST", "uploads", body, 200)["id"])
	c.append(path, 0, data, 204)
	return str(c.call("POST", path+"/complete", M{}, 200)["node_id"])
}

// 建一个带子项的目录和一个根文件，并全部移入回收站。返回回收站里的当前版本。
func seedTrash(t *testing.T, c client) (folder, file M) {
	t.Helper()
	root := c.call("GET", "nodes", nil, 200)["root_id"]
	c.headers.Set("Idempotency-Key", key())
	folder = c.call("POST", "nodes", M{"parent_id": root, "name": "目录"}, 200)
	uploadInto(t, c, str(folder["id"]), "子文件.txt", "inner-payload")
	fileID := uploadInto(t, c, str(root), "根文件.txt", "root-payload")
	items := []M{
		{"node": folder["id"], "revision": folder["revision"], "action": "trash"},
		{"node": fileID, "revision": c.call("GET", "nodes/"+fileID, nil, 200)["revision"], "action": "trash"},
	}
	c.headers.Set("Idempotency-Key", key())
	c.call("POST", "node-actions", M{"items": items}, 200)
	for _, row := range c.call("GET", "trash", nil, 200)["items"].([]any) {
		entry := row.(M)
		if entry["id"] == folder["id"] {
			folder = entry
		} else {
			file = entry
		}
	}
	return folder, file
}

func TestTrashSummaryCountsSubtree(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	seedTrash(t, c)
	summary := c.call("GET", "trash/summary", nil, 200)
	// 两个回收站顶点，目录子树里的子文件也要计入节点数和占用。
	if num(summary["items"]) != 2 || num(summary["nodes"]) != 3 {
		t.Fatal(summary)
	}
	if num(summary["bytes"]) != int64(len("root-payload")+len("inner-payload")) {
		t.Fatal(summary)
	}
}

func TestTrashRestoreAll(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	seedTrash(t, c)
	c.headers.Set("Idempotency-Key", "restore-all-1")
	first := c.call("POST", "trash/restore-all", M{}, 200)
	if num(first["restored"]) != 2 || len(first["failed"].([]any)) != 0 {
		t.Fatal(first)
	}
	// 同一幂等键重放返回原结果，不会重复恢复。
	c.headers.Set("Idempotency-Key", "restore-all-1")
	if num(c.call("POST", "trash/restore-all", M{}, 200)["restored"]) != 2 {
		t.Fatal("重放结果不一致")
	}
	if num(c.call("GET", "trash/summary", nil, 200)["items"]) != 0 {
		t.Fatal("恢复后回收站仍有条目")
	}
	// 恢复后的子文件重新可见。
	items := c.call("GET", "nodes?limit=200", nil, 200)["items"].([]any)
	if len(items) != 2 {
		t.Fatal(items)
	}
}

func TestTrashEmptyScopeIsFixed(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	seedTrash(t, c)
	scope := c.call("GET", "trash/purge-scope", nil, 200)
	if num(scope["count"]) != 3 {
		t.Fatal(scope)
	}
	// 令牌与范围绑定：执行前新增的回收项不能被同一次清空带走。
	late := c.call("GET", "nodes/"+uploadInto(t, c, str(c.call("GET", "nodes", nil, 200)["root_id"]), "后来.txt", "late"), nil, 200)
	c.headers.Set("Idempotency-Key", key())
	c.call("POST", "node-actions", M{"items": []M{{"node": late["id"], "revision": late["revision"], "action": "trash"}}}, 200)
	c.headers.Set("Confirm-Deletion", str(scope["confirmation"]))
	c.call("DELETE", "trash", nil, 412)
	c.headers.Set("Confirm-Deletion", str(scope["confirmation"]))
	c.call("DELETE", "trash", nil, 412)
	// 重新取范围后令牌才匹配，且只包含当前全部回收项。
	scope = c.call("GET", "trash/purge-scope", nil, 200)
	if num(scope["count"]) != 4 {
		t.Fatal(scope)
	}
	c.headers.Set("Confirm-Deletion", str(scope["confirmation"]))
	if num(c.call("DELETE", "trash", nil, 200)["count"]) != 4 {
		t.Fatal("清空数量不符")
	}
	if num(c.call("GET", "trash/summary", nil, 200)["nodes"]) != 0 {
		t.Fatal("清空后仍有节点")
	}
	if len(query(r.db, "select 1 from blob")) != 0 {
		t.Fatal("清空后原件未释放")
	}
}

func TestTrashBatchPurge(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	folder, file := seedTrash(t, c)
	items := []M{
		{"node": folder["id"], "revision": folder["revision"]},
		{"node": file["id"], "revision": file["revision"]},
	}
	c.headers.Set("Idempotency-Key", key())
	scope := c.call("POST", "trash/scope", M{"items": items}, 200)
	if num(scope["count"]) != 3 {
		t.Fatal(scope)
	}
	// 版本变化后必须重新取范围。
	c.headers.Set("Idempotency-Key", key())
	c.call("POST", "trash/purge", M{"items": items}, 412)
	c.headers.Set("Confirm-Deletion", str(scope["confirmation"]))
	if num(c.call("POST", "trash/purge", M{"items": items}, 200)["count"]) != 3 {
		t.Fatal("批量清除数量不符")
	}
	if num(c.call("GET", "trash/summary", nil, 200)["nodes"]) != 0 {
		t.Fatal("批量清除后仍有节点")
	}
	// 未选中的条目不受影响。
	if len(query(r.db, "select 1 from node where trashed is not null")) != 0 {
		t.Fatal("仍有回收项")
	}
}

// 预览派生尺寸与缓存头。缺少 FFmpeg 时跳过，避免把环境问题当成回归。
func TestPreviewVariantAndCache(t *testing.T) {
	r, path, _ := newRoot(t)
	var node M
	c := login(t, r)
	img := image.NewRGBA(image.Rect(0, 0, 800, 600))
	for x := range 800 {
		for y := range 600 {
			img.Set(x, y, color.RGBA{uint8(x % 255), uint8(y % 255), 90, 255})
		}
	}
	var buf bytes.Buffer
	if e := png.Encode(&buf, img); e != nil {
		t.Fatal(e)
	}
	data := buf.String()
	path2 := c.start("图.png", data)
	c.append(path2, 0, data, 204)
	node = c.call("GET", "nodes/"+str(c.call("POST", path2+"/complete", M{}, 200)["node_id"]), nil, 200)
	c.call("GET", "nodes/"+str(node["id"])+"/preview?size=999", nil, 422)

	fetch := func(query string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", origin+"/api/v1/nodes/"+str(node["id"])+"/preview"+query, nil)
		req.Header = c.headers.Clone()
		w := httptest.NewRecorder()
		c.h.ServeHTTP(w, req)
		return w
	}
	// 大图与派生图都可能先返回 202，轮询到真正生成完成。
	var large, small *httptest.ResponseRecorder
	for i := 0; i < 120; i++ {
		if large == nil || large.Code == 202 {
			large = fetch("")
		}
		if small == nil || small.Code == 202 {
			small = fetch("?size=320")
		}
		if large.Code == 200 && small.Code == 200 {
			break
		}
		if large.Code == 415 {
			t.Skip("当前环境无法生成预览")
		}
		time.Sleep(250 * time.Millisecond)
	}
	if large.Code != 200 || small.Code != 200 {
		if _, e := os.Stat(".tools/ffmpeg"); e != nil {
			t.Skip("缺少 FFmpeg，跳过预览派生验证")
		}
		t.Fatalf("预览未就绪 large=%d small=%d", large.Code, small.Code)
	}
	if !strings.Contains(large.Header().Get("Cache-Control"), "private, no-cache") || large.Header().Get("ETag") == "" {
		t.Fatal("大图缺少缓存头", large.Header())
	}
	if !strings.Contains(small.Header().Get("Cache-Control"), "private, no-cache") || small.Header().Get("ETag") == "" {
		t.Fatal("派生图缺少缓存头", small.Header())
	}
	if small.Body.Len() >= large.Body.Len() {
		t.Fatal("派生图没有变小", small.Body.Len(), large.Body.Len())
	}
	// 派生图必须落盘，重复请求直接命中缓存。
	blob := strings.TrimPrefix(path2, "uploads/")
	if _, e := os.Stat(filepath.Join(path, "cache", digest("preview:" + blob + ":320")[:32])); e != nil {
		t.Fatal("派生文件未落盘", e)
	}
	req := httptest.NewRequest("GET", origin+"/api/v1/nodes/"+str(node["id"])+"/preview?size=320", nil)
	req.Header = c.headers.Clone()
	req.Header.Set("If-None-Match", small.Header().Get("ETag"))
	w := httptest.NewRecorder()
	c.h.ServeHTTP(w, req)
	if w.Code != http.StatusNotModified {
		t.Fatal("未命中协商缓存", w.Code)
	}
}

func TestTrashNestedConflict(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	folder, _ := seedTrash(t, c)
	exec(r.db, "update node set trashed=unixepoch() where parent=?", folder["id"])
	root := c.call("GET", "nodes", nil, 200)["root_id"]
	uploadInto(t, c, str(root), "根文件.txt", "different")
	c.headers.Set("Idempotency-Key", key())
	result := c.call("POST", "trash/restore-all", M{}, 200)
	if num(result["restored"]) != 2 || len(result["failed"].([]any)) != 1 {
		t.Fatal(result)
	}
}

func TestTrashLargeTree(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	folder, _ := seedTrash(t, c)
	exec(r.db, `with recursive seq(n) as (values(1) union all select n+1 from seq where n<1000)
 insert into node(id,owner,parent,name,name_key,created) select 'z'||n,owner,id,'z'||n,'z'||n,unixepoch() from node,seq where id=?`, folder["id"])
	scope := c.call("GET", "trash/purge-scope", nil, 200)
	c.headers.Set("Confirm-Deletion", str(scope["confirmation"]))
	if num(c.call("DELETE", "trash", nil, 200)["count"]) != 1003 {
		t.Fatal(scope)
	}
}
