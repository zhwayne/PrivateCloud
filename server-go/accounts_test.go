package cloud

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWebSetup(t *testing.T) {
	r, _, _ := newRoot(t)
	c := client{t, r.Handler(origin, ""), http.Header{"Origin": {origin}}}
	if c.call("GET", "setup", nil, 200)["required"] != true {
		t.Fatal("未提示初始化")
	}
	p := M{"password": password}
	remote := "https://192.168.0.20"
	lan := client{t, r.Handler(remote, ""), http.Header{"Origin": {remote}}}
	lan.call("POST", "setup", p, 403)
	c.call("POST", "register", p, 404)
	c.call("POST", "admin/users", p, 401)
	c.call("POST", "setup", M{"password": "short"}, 422)
	c.call("POST", "setup", M{"username": "oops", "password": password}, 422)
	c.call("POST", "setup", p, 204)
	c.call("POST", "setup", p, 409)
	if c.call("GET", "setup", nil, 200)["required"] != false {
		t.Fatal("重复初始化")
	}
	who := c.call("POST", "sessions", M{"username": "admin", "password": password}, 200)
	if who["role"] != "admin" {
		t.Fatal(who["role"])
	}
	c.call("PATCH", "admin/users/"+str(who["owner"]), M{"enabled": false}, 403)
}
func TestAccountBoundaries(t *testing.T) {
	r, _, _ := newRoot(t)
	admin := login(t, r)
	const path = "admin/users"
	member := M{"username": "测试Straße", "password": "isolated_member_secret"}
	admin.call("POST", path, M{"username": "other", "password": password, "role": "admin"}, 422)
	u := admin.call("POST", path, member, 200)
	uid := str(u["id"])
	edit := path + "/" + uid
	if u["role"] != "user" || u["enabled"] != true || strings.Contains(encode(admin.call("GET", path, nil, 200)), "password") {
		t.Fatal("账号信息错误")
	}
	member["username"] = "测试STRASSE"
	admin.call("POST", path, member, 409)
	if len(query(r.db, "select id from node where parent is null")) != 2 {
		t.Fatal("创建冲突未回滚")
	}
	user := client{t, admin.h, http.Header{"Origin": {origin}}}
	user.call("POST", "sessions", member, 200)
	user.call("GET", path, nil, 403)
	admin.headers.Set("Idempotency-Key", key())
	album := str(admin.call("POST", "albums", M{"title": "管理员相册"}, 200)["id"])
	user.call("GET", "albums/"+album, nil, 404)
	user.headers.Set("If-Match", "1")
	user.headers.Set("Idempotency-Key", key())
	user.call("POST", "albums/"+album+"/copies", M{"title": "副本"}, 404)
	user.call("POST", "photo-actions", M{"action": "add", "album": album, "revision": 1, "items": []M{{"id": "a", "revision": 1}}}, 404)
	user.headers.Del("If-Match")
	user.headers.Del("Idempotency-Key")
	user.call("POST", path, member, 403)
	user.call("PATCH", edit, M{"enabled": true}, 403)
	user.call("GET", "nodes/"+str(admin.call("GET", "nodes", nil, 200)["root_id"]), nil, 404)
	if user.call("GET", "nodes", nil, 200)["root_id"] != uid {
		t.Fatal("网盘根不匹配")
	}
	up := user.start("私有文件", "x")
	user.append(up, 0, "x", 204)
	file := user.call("POST", up+"/complete", M{}, 200)
	admin.call("GET", "nodes/"+str(file["node_id"])+"/content", nil, 404)
	device := client{t, admin.h, http.Header{}}
	credentials := M{"username": member["username"], "password": member["password"], "label": "device"}
	for _, change := range []M{{"enabled": false}, {"password": "isolated_replacement"}} {
		tokens := device.call("POST", "device-sessions", credentials, 200)
		device.headers.Set("Authorization", "Bearer "+str(tokens["access_token"]))
		device.call("GET", "nodes", nil, 200)
		admin.call("PATCH", edit, change, 200)
		user.call("GET", "nodes", nil, 401)
		device.call("GET", "nodes", nil, 401)
		device.headers.Del("Authorization")
		device.call("POST", "device-sessions/refresh", M{"device_id": tokens["device_id"], "refresh_token": tokens["refresh_token"]}, 401)
		user.call("POST", "sessions", member, 401)
		if change["enabled"] == false {
			admin.call("PATCH", edit, M{"enabled": true}, 200)
		} else {
			member["password"] = change["password"]
		}
		user.call("POST", "sessions", member, 200)
		if user.call("GET", "nodes/"+str(file["node_id"])+"/content", nil, 200)["data"] != "x" {
			t.Fatal("文件丢失")
		}
	}
	device.headers.Del("Authorization")
	d := device.call("POST", "device-sessions", M{"username": "admin", "password": password, "label": "admin device"}, 200)
	device.headers.Set("Authorization", "Bearer "+str(d["access_token"]))
	device.call("GET", path, nil, 403)
	admin.headers.Del("X-CSRF-Token")
	admin.call("POST", path, member, 403)
}
func TestLegacyAdministrator(t *testing.T) {
	r, path, sig := newRoot(t)
	admin := login(t, r)
	owner := admin.call("GET", "nodes", nil, 200)["root_id"]
	rollbackAlbums(r.db)
	exec(r.db, "drop table account_profile")
	exec(r.db, "update alembic_version set version_num='0007'")
	check(r.Close())
	check(Migrate(path, sig))
	check(Migrate(path, sig))
	files, e := filepath.Glob(filepath.Join(path, "db/before-0008-*.sqlite"))
	check(e)
	if len(files) != 1 {
		t.Fatal("升级前副本数量错误")
	}
	old := openSnapshot(files[0], true)
	defer old.Close()
	if one(old, "select version_num from alembic_version")["version_num"] != "0007" {
		t.Fatal("旧版副本发生变化")
	}
	folder := filepath.Join(filepath.Dir(path), "snapshot")
	check(os.Mkdir(folder, 0700))
	snap := filepath.Join(folder, "snapshot.sqlite")
	copyFile(files[0], snap)
	doc := manifest{1, "0007", "0.1.0", sig, "2026-12-12T00:00:00+00:00", checksum(snap), []entry{}, 0}
	file := filepath.Join(folder, "manifest.json")
	save(file, strings.NewReader(encode(doc)))
	save(filepath.Join(folder, "COMPLETE"), strings.NewReader(checksum(file)))
	restored := filepath.Join(filepath.Dir(path), "restored")
	newID := restore(folder, restored, "test")
	for dir, signature := range map[string]string{path: sig, restored: "test:" + newID} {
		db, e := OpenRoot(dir, signature)
		check(e)
		c := client{t, db.Handler(origin, ""), http.Header{"Origin": {origin}}}
		who := c.call("POST", "sessions", M{"username": "admin", "password": password}, 200)
		if who["owner"] != owner || who["role"] != "admin" {
			t.Fatal("旧账号未正确升级")
		}
		c.call("POST", "setup", M{"password": password}, 409)
		check(db.Close())
	}
}

func TestDualOrigin(t *testing.T) {
	r, _, _ := newRoot(t)
	const host = "192.168.31.167:8443"
	h := r.DualHandler(origin, "", host)
	local := client{t, h, http.Header{"Origin": {origin}}}
	local.call("POST", "setup", M{"password": password}, 204)
	post := func(authority, from string, status int) {
		t.Helper()
		req := httptest.NewRequest("POST", "https://"+authority+"/api/v1/sessions", strings.NewReader(encode(M{"username": "admin", "password": password})))
		req.Header.Set("Origin", from)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != status {
			t.Fatalf("状态码 %d，期望 %d", rec.Code, status)
		}
		if status == 200 && !strings.Contains(rec.Header().Get("Set-Cookie"), "Secure") {
			t.Fatal("缺少安全 Cookie")
		}
	}
	post("other.invalid", "https://"+host, 421)
	post(host, origin, 403)
	post(host, "https://"+host, 200)
}
