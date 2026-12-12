package cloud

import (
	"fmt"
	"net/http"
	"os"
	"strings"
	"testing"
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
	var previous, assetID string
	for version := 1; version <= 2; version++ {
		if version == 2 {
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
	if num(web.call("GET", "assets/"+assetID, nil, 200)["removed"]) != 1 {
		t.Fatal("未保留来源移除标记")
	}
	if web.call("GET", "asset-resources/"+previous+"/content", nil, 200)["data"] != "photo" {
		t.Fatal("移除来源后删除了原件")
	}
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
