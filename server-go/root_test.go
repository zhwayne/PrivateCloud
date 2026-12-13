package cloud

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
)

const password = "隔离测试_password_123"
const origin = "http://127.0.0.1:8000"

func newRoot(t *testing.T) (*Root, string, string) {
	t.Helper()
	dir, e := filepath.EvalSymlinks(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	path := filepath.Join(dir, "云 ?#")
	id, e := Initialize(path, "test")
	if e != nil {
		t.Fatal(e)
	}
	r, e := OpenRoot(path, "test:"+id)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { r.Close() })
	return r, path, "test:" + id
}

func TestRoot(t *testing.T) {
	r, path, sig := newRoot(t)
	if _, e := OpenRoot(path, sig); !errors.Is(e, syscall.EWOULDBLOCK) {
		t.Fatal(e)
	}
	if _, e := Initialize(path, "test"); e == nil {
		t.Fatal("复用已有根")
	}
	r.initializeAdmin(password)
	if _, e := protect(func() any { r.initializeAdmin(password); return nil }); e == nil {
		t.Fatal("重复账户")
	}
	hash := str(one(r.db, "select password from account")["password"])
	if !matchesPassword(hash, password) || matchesPassword(hash, "wrong") || matchesPassword("bad", "wrong") {
		t.Fatal("密码校验错误")
	}
	exec(r.db, "update alembic_version set version_num='0006'")
	check(r.Close())
	for _, s := range []string{sig, "test:wrong"} {
		if db, e := OpenRoot(path, s); e == nil {
			db.Close()
			t.Fatal("接受旧版本或错根")
		}
	}
}

type client struct {
	t       *testing.T
	h       http.Handler
	headers http.Header
}

func (c client) call(method, path string, body any, status int) M {
	c.t.Helper()
	var raw string
	if b, ok := body.(string); ok {
		raw = b
	} else if body != nil {
		raw = encode(body)
	}
	req := httptest.NewRequest(method, origin+"/api/v1/"+path, strings.NewReader(raw))
	req.Header = c.headers.Clone()
	if method == "PATCH" && strings.HasPrefix(path, "uploads/") {
		req.Header.Set("Content-Type", "application/octet-stream")
		req.Header.Set("Upload-Checksum", digest(raw))
	}
	w := httptest.NewRecorder()
	c.h.ServeHTTP(w, req)
	if w.Code != status {
		c.t.Fatalf("%s %s 状态 %d 预期 %d %s", method, path, w.Code, status, w.Body.String())
	}
	if status == 204 {
		return nil
	}
	if w.Header().Get("Content-Type") != "application/json" {
		return M{"data": w.Body.String()}
	}
	result := decodeMap(w.Body.String())
	if status >= 400 {
		if result["error"].(M)["request_id"] != w.Header().Get("X-Request-ID") {
			c.t.Fatal("请求号不一致")
		}
	}
	if path == "sessions" && status == 200 {
		cookie := w.Result().Cookies()[0]
		if !cookie.HttpOnly || cookie.SameSite != http.SameSiteStrictMode {
			c.t.Fatal("Cookie 属性错误")
		}
		c.headers.Set("Cookie", cookie.String()[:strings.Index(cookie.String(), ";")])
		c.headers.Set("X-CSRF-Token", str(result["csrf_token"]))
	}
	return result
}

func login(t *testing.T, r *Root) client {
	t.Helper()
	r.initializeAdmin(password)
	c := client{t, r.Handler(origin, ""), http.Header{"Origin": {origin}}}
	c.call("GET", "sessions/current", nil, 401)
	c.call("POST", "sessions", M{"password": password}, 200)
	return c
}

func (c client) start(name, data string) string {
	c.headers.Set("Idempotency-Key", name)
	parent := c.call("GET", "nodes", nil, 200)["root_id"]
	body := M{"parent_id": parent, "name": name, "size": len(data), "sha256": digest(data)}
	id := c.call("POST", "uploads", body, 200)["id"]
	if c.call("POST", "uploads", body, 200)["id"] != id {
		c.t.Fatal("重放创建不同会话")
	}
	body["name"] = "different"
	c.call("POST", "uploads", body, 409)
	return "uploads/" + str(id)
}

func (c client) append(path string, pos int, data string, status int) {
	c.headers.Set("Upload-Offset", strconv.Itoa(pos))
	c.call("PATCH", path, data, status)
}

func TestRecovery(t *testing.T) {
	r, path, sig := newRoot(t)
	c := login(t, r)
	up := c.start("中文.txt", "abcde")
	c.append(up, 0, "ab", 204)
	c.append(up, 0, "ab", 409)
	id := strings.TrimPrefix(up, "uploads/")
	stage := filepath.Join(path, "staging", id)
	f, e := os.OpenFile(stage, os.O_APPEND|os.O_WRONLY, 0)
	check(e)
	_, e = f.WriteString("未确认")
	check(e)
	check(f.Close())
	check(r.Close())
	r, e = OpenRoot(path, sig)
	check(e)
	defer r.Close()
	c.h = r.Handler(origin, "")
	c.append(up, 2, "cde", 204)
	// 模拟发布意图提交和硬链接完成后进程中止，连续两次对账不能重复绑定。
	exec(r.db, "update upload set state='publishing' where id=?", id)
	s := service{Root: r, path: path}
	dest := s.file("objects", id, true)
	check(os.Link(stage, dest))
	for range 2 {
		if issues := s.reconcile(); len(issues) != 0 {
			t.Fatal(issues)
		}
	}
	result := c.call("POST", up+"/complete", M{}, 200)
	if result["sha256"] != digest("abcde") {
		t.Fatal(result)
	}
	file := "nodes/" + str(result["node_id"]) + "/content"
	c.headers.Set("Range", "bytes=1-3")
	if c.call("GET", file, nil, 206)["data"] != "bcd" {
		t.Fatal("范围错误")
	}
	c.headers.Set("Range", "bytes=5-")
	c.call("GET", file, nil, 416)
	c.headers.Del("Range")
	check(os.WriteFile(dest, []byte("xxxxx"), 0600))
	if len(s.reconcile()) == 0 {
		t.Fatal("未发现等长损坏")
	}
	c.call("GET", file, nil, 409)
	if _, e := Maintenance(r, []string{"backup", filepath.Join(filepath.Dir(path), "bad")}, "test"); e == nil {
		t.Fatal("损坏根仍允许备份")
	}
}

func TestOfflineRestore(t *testing.T) {
	r, path, sig := newRoot(t)
	c := login(t, r)
	file := c.start("sample", "abc")
	c.append(file, 0, "abc", 204)
	node := c.call("POST", file+"/complete", M{}, 200)["node_id"]
	up := c.start("续传", "xyz")
	c.append(up, 0, "x", 204)
	dir := filepath.Dir(path)
	backup := filepath.Join(dir, "backup")
	restored := filepath.Join(dir, "restored")
	if _, e := Maintenance(r, []string{"backup", backup}, "test"); e != nil {
		t.Fatal(e)
	}
	check(r.Close())
	check(os.Rename(path, path+".offline"))
	id, e := Maintenance(nil, []string{"restore", backup, restored}, "test")
	check(e)
	if sig == "test:"+id {
		t.Fatal("未轮换身份")
	}
	dst, e := OpenRoot(restored, "test:"+id)
	check(e)
	defer dst.Close()
	c.h = dst.Handler(origin, "")
	c.call("GET", "nodes", nil, 401)
	c.call("POST", "sessions", M{"password": password}, 200)
	if c.call("GET", "nodes/"+str(node)+"/content", nil, 200)["data"] != "abc" {
		t.Fatal("恢复内容错误")
	}
	c.append(up, 1, "yz", 204)
	c.call("POST", up+"/complete", M{}, 200)
	check(os.WriteFile(filepath.Join(backup, strings.TrimPrefix(up, "uploads/")), []byte("z"), 0600))
	if _, e := Maintenance(nil, []string{"verify", backup}, "test"); e == nil {
		t.Fatal("损坏前缀未拒绝")
	}
}

func TestDevices(t *testing.T) {
	r, _, _ := newRoot(t)
	web := login(t, r)
	a := client{t, web.h, http.Header{}}
	b := client{t, web.h, http.Header{}}
	var d M
	for i, c := range []client{a, b} {
		d = c.call("POST", "device-sessions", M{"label": fmt.Sprint(i), "password": password}, 200)
		c.headers.Set("Authorization", "Bearer "+str(d["access_token"]))
	}
	path := a.start("file", "ab")
	b.call("GET", path, nil, 404)
	web.call("GET", path, nil, 404)
	b.headers.Del("Authorization")
	body := M{"device_id": d["device_id"], "refresh_token": d["refresh_token"]}
	b.call("POST", "device-sessions/refresh", body, 200)
	b.call("POST", "device-sessions/refresh", body, 401)
	web.headers.Del("X-CSRF-Token")
	web.call("DELETE", "sessions/current", nil, 403)
}

func TestContractRoutes(t *testing.T) {
	r, _, _ := newRoot(t)
	h := r.Handler(origin, "")
	var spec struct{ Paths map[string]M }
	check(json.Unmarshal(contract, &spec))
	for path, verbs := range spec.Paths {
		for method := range verbs {
			req := httptest.NewRequest(strings.ToUpper(method), origin+path, nil)
			w := httptest.NewRecorder()
			h.ServeHTTP(w, req)
			if w.Code == 404 || w.Code == 405 {
				t.Errorf("缺少路由 %s %s", method, path)
			}
		}
	}
}

func TestUpgradeRollback(t *testing.T) {
	r, path, sig := newRoot(t)
	c := login(t, r)
	up := c.start("照片", "abc")
	c.append(up, 0, "abc", 204)
	n := c.call("POST", up+"/complete", M{}, 200)
	rollbackAlbums(r.db)
	exec(r.db, "drop table account_profile")
	exec(r.db, "drop table backup_record")
	exec(r.db, "update alembic_version set version_num='0006'")
	check(r.Close())
	saved := filepath.Join(filepath.Dir(path), "previous.sqlite")
	copyFile(filepath.Join(path, "db/cloud.sqlite"), saved)
	for range 2 {
		check(Migrate(path, sig))
	}
	db, e := OpenRoot(path, sig)
	check(e)
	defer db.Close()
	c.h = db.Handler(origin, "")
	if c.call("GET", "nodes/"+str(n["node_id"])+"/content", nil, 200)["data"] != "abc" {
		t.Fatal("升级后内容变化")
	}
	old := openSnapshot(saved, true)
	defer old.Close()
	if one(old, "select version_num from alembic_version")["version_num"] != "0006" || one(old, "select digest from blob")["digest"] != digest("abc") {
		t.Fatal("旧库快照不一致")
	}
}

func TestSymlinksAndVersion(t *testing.T) {
	r, path, sig := newRoot(t)
	check(r.Close())
	link := path + "-link"
	check(os.Symlink(path, link))
	if db, e := OpenRoot(link, sig); e == nil {
		db.Close()
		t.Fatal("允许符号链接根")
	}
	if db, e := OpenRoot(path, "test:00000000-0000-0000-0000-000000000000"); e == nil {
		db.Close()
		t.Fatal("错误接受根身份")
	}
	db, e := OpenRoot(path, sig)
	check(e)
	exec(db.db, "update volume set signature='wrong'")
	check(db.Close())
	if db, e = OpenRoot(path, sig); e == nil {
		db.Close()
		t.Fatal("错误接受数据库身份")
	}
}

func TestRelink(t *testing.T) {
	r, _, _ := newRoot(t)
	web := login(t, r)
	c := client{t, web.h, http.Header{}}
	d := c.call("POST", "device-sessions", M{"password": password, "label": "test"}, 200)
	id := str(d["device_id"])
	token, e := Maintenance(r, []string{"relink", id}, "test")
	check(e)
	body := M{"device_id": id, "refresh_token": token}
	c.call("POST", "device-sessions/refresh", body, 200)
	c.call("POST", "device-sessions/refresh", body, 401)
	web.call("DELETE", "device-sessions/"+id, nil, 204)
	if _, e = Maintenance(r, []string{"relink", id}, "test"); e == nil {
		t.Fatal("已撤销设备重连")
	}
}

func TestAPIErrorEnvelope(t *testing.T) {
	r, _, _ := newRoot(t)
	c := client{t, r.Handler(origin, ""), http.Header{}}
	c.call("GET", "unknown", nil, 404)
	c.call("OPTIONS", "sessions", nil, 405)
}

func rollbackAlbums(db database) {
	exec(db, "drop table preview_variant; drop index library_visible; alter table asset drop column adjusted_taken; alter table asset drop column hidden; alter table asset drop column archived; drop table album_cover; drop index member_order; drop index asset_trash; alter table asset drop column caption; alter table asset drop column trashed")
}

func TestUpgrade0010(t *testing.T) {
	r, path, sig := newRoot(t)
	c := login(t, r)
	up := c.start("保留内容", "abc")
	c.append(up, 0, "abc", 204)
	n := c.call("POST", up+"/complete", M{}, 200)
	exec(r.db, "drop table preview_variant")
	exec(r.db, "update alembic_version set version_num='0010'")
	check(r.Close())
	check(Migrate(path, sig))
	check(Migrate(path, sig))
	db, err := OpenRoot(path, sig)
	check(err)
	defer db.Close()
	c.h = db.Handler(origin, "")
	if c.call("GET", "nodes/"+str(n["node_id"])+"/content", nil, 200)["data"] != "abc" {
		t.Fatal("升级后内容变化")
	}
}
