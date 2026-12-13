package cloud

import (
	"crypto/sha256"
	"crypto/subtle"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type service struct {
	uploadsInFlight chan struct{}
	*Root
	origin, path, lanOrigin string
	loginMu                 sync.Mutex
	attempts                []loginFailure
	locks                   [128]sync.Mutex
	issues                  int
	checkpoint              func(string)
}

type loginFailure struct {
	at   time.Time
	name string
}

type request struct {
	*service
	*http.Request
	origin                    string
	w                         http.ResponseWriter
	owner, device, token, raw string
	username, role            string
	body                      M
}

type handler func(*request) any

const maxChunk = 4 << 20

func digest(s string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }
func (a *request) originOK() bool {
	return len(a.Header.Values("Origin")) == 1 && a.Header.Get("Origin") == a.origin
}

func (a *request) version() int64 {
	n, e := strconv.ParseInt(a.Header.Get("If-Match"), 10, 64)
	require(e == nil && n > 0, 422)
	return n
}

func (a *request) authenticate() {
	h := a.Header.Values("Authorization")
	if len(h) > 0 {
		require(a.raw == "" && len(h) == 1 && strings.HasPrefix(h[0], "Bearer "), 403)
		a.raw = h[0][7:]
	} else {
		require(a.raw != "", 401)
		if a.Method != "GET" && a.Method != "HEAD" {
			require(a.originOK() && subtle.ConstantTimeCompare([]byte(a.Header.Get("X-CSRF-Token")), []byte(digest("csrf:"+a.raw))) == 1, 403)
		}
	}
	a.token = digest(a.raw)
	row := find(a.db, "select l.owner,l.device,p.username,p.role from login l join account_profile p on p.owner=l.owner where p.enabled=1 and l.token=? and expires>unixepoch() and revoked is null", a.token)
	require(row != nil && (row["device"] != nil) == (len(h) > 0), 401)
	a.owner = str(row["owner"])
	a.device = str(row["device"])
	a.username = str(row["username"])
	a.role = str(row["role"])
}

func (a *request) login() any {
	web := a.URL.Path == "/api/v1/sessions"
	refresh := strings.HasSuffix(a.URL.Path, "/refresh")
	require(len(a.Header.Values("Authorization")) == 0, 403)
	if web {
		require(a.originOK(), 403)
	} else {
		require(len(a.Header.Values("Origin"))+len(a.Header.Values("Cookie")) == 0, 403)
	}
	token := base64.RawURLEncoding.EncodeToString(random(32))
	next := base64.RawURLEncoding.EncodeToString(random(48))
	device := str(a.body["device_id"])
	if refresh {
		require(exec(a.db, "update login set token=?,refresh=?,expires=unixepoch()+900,refresh_until=unixepoch()+2592000 where device=? and refresh=? and refresh_until>unixepoch() and revoked is null and owner in (select owner from account_profile where enabled=1)", digest(token), digest(next), device, digest(str(a.body["refresh_token"]))) == 1, 401)
	} else {
		label := str(a.body["label"])
		password, ok := a.body["password"].(string)
		require(ok && utf8.RuneCountInString(password) <= 256 && (web || label != "" && utf8.RuneCountInString(label) <= 80), 422)
		a.loginMu.Lock()
		defer a.loginMu.Unlock()
		username := strings.TrimSpace(str(a.body["username"]))
		// 兼容旧版只提交密码的客户端，固定匹配原单账户，不枚举其他用户。
		if _, exists := a.body["username"]; !exists {
			username = "admin"
		}
		require(username != "" && utf8.RuneCountInString(username) <= 64, 422)
		nameKey := fold(username)
		for len(a.attempts) > 0 && time.Since(a.attempts[0].at) >= time.Minute {
			a.attempts = a.attempts[1:]
		}
		count := 0
		for _, v := range a.attempts {
			if v.name == nameKey {
				count++
			}
		}
		if count >= 5 || len(a.attempts) >= 60 {
			a.w.Header().Set("Retry-After", "60")
			fail(429)
		}
		account := find(a.db, "select a.id,a.password,p.username,p.role from account a join account_profile p on p.owner=a.id where p.name_key=? and p.enabled=1", nameKey)
		if account == nil || !matchesPassword(str(account["password"]), password) {
			a.attempts = append(a.attempts, loginFailure{time.Now(), nameKey})
			fail(401)
		}
		if web {
			write(a.db, func(tx database) any {
				if a.raw != "" {
					exec(tx, "update login set revoked=unixepoch() where token=? and device is null", digest(a.raw))
				}
				exec(tx, "insert into login(token,owner,expires) values(?,?,unixepoch()+43200)", digest(token), account["id"])
				return nil
			})
			http.SetCookie(a.w, &http.Cookie{Name: "pc_session", Value: token, Path: "/", MaxAge: 43200, Secure: strings.HasPrefix(a.origin, "https:"), HttpOnly: true, SameSite: http.SameSiteStrictMode})
			return M{"owner": account["id"], "username": account["username"], "role": account["role"], "csrf_token": digest("csrf:" + token)}
		}
		device = key()
		exec(a.db, "insert into login values(?,?,?,?,unixepoch()+900,?,unixepoch()+2592000,null)", digest(token), account["id"], device, label, digest(next))
	}
	return M{"device_id": device, "access_token": token, "refresh_token": next, "expires_in": 900}
}

func (a *request) sessions() any {
	if a.URL.Path == "/api/v1/sessions/current" && a.Method == "DELETE" {
		exec(a.db, "update login set revoked=unixepoch() where token=?", a.token)
		if a.device == "" {
			http.SetCookie(a.w, &http.Cookie{Name: "pc_session", Path: "/", MaxAge: -1})
		}
		return nil
	}
	require(a.device == "", 403)
	if a.Method == "DELETE" {
		require(exec(a.db, "update login set revoked=unixepoch() where owner=? and device=?", a.owner, a.PathValue("device")) == 1, 404)
		return nil
	}
	if strings.HasSuffix(a.URL.Path, "/current") {
		return M{"owner": a.owner, "username": a.username, "role": a.role, "csrf_token": digest("csrf:" + a.raw)}
	}
	return M{"items": query(a.db, "select device device_id,label from login where owner=? and device is not null and revoked is null", a.owner)}
}

var messages = map[int][2]string{
	401: {"unauthorized", "身份验证失败"},
	403: {"forbidden", "禁止访问"},
	404: {"not_found", "资源不存在"},
	405: {"method_not_allowed", "方法不支持"},
	409: {"conflict", "状态冲突"},
	410: {"expired", "上传已过期"},
	411: {"request_failed", "请求失败"},
	412: {"stale", "版本已变化"},
	413: {"too_large", "请求过大"},
	415: {"unsupported_media", "不支持的媒体类型"},
	416: {"invalid_range", "范围无效"},
	422: {"invalid_request", "参数错误"},
	429: {"rate_limited", "请稍后重试"},
	500: {"internal_error", "服务内部错误"},
	507: {"no_space", "空间不足"},
}

//go:embed openapi.json
var contract json.RawMessage

type streamed struct{}

func (s *service) serve(fn handler, public bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id := key()
		if strings.HasPrefix(s.origin, "https:") {
			defer func() { log.Printf("id=%s route=%s", id, r.Pattern) }()
		}
		h := w.Header()
		h.Set("X-Request-ID", id)
		h.Set("Cache-Control", "no-store")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Content-Type-Options", "nosniff")
		defer func() {
			if x := recover(); x != nil {
				if x == http.ErrAbortHandler {
					panic(x)
				}
				f, ok := x.(failure)
				if !ok {
					log.Printf("id=%s failure=%T", id, x)
					f = failure{500, "", M{}}
				}
				msg := messages[f.status]
				if f.code == "" {
					f.code = msg[0]
				}
				h.Set("Content-Type", "application/json")
				w.WriteHeader(f.status)
				json.NewEncoder(w).Encode(M{"error": M{"code": f.code, "message": msg[1], "details": f.details, "request_id": id}})
			}
		}()
		require(r.ContentLength >= 0, 411)
		require(r.ContentLength <= maxChunk, 413)
		origin := s.origin
		if s.lanOrigin != "" && r.TLS != nil {
			origin = s.lanOrigin
		}
		a := &request{origin: origin, service: s, Request: r, w: w, body: M{}}
		if c, e := r.Cookie("pc_session"); e == nil {
			a.raw = c.Value
		}
		if !public {
			a.authenticate()
		}
		if r.ContentLength > 0 && !(r.Method == "PATCH" && strings.HasPrefix(r.URL.Path, "/api/v1/uploads/")) {
			d := json.NewDecoder(r.Body)
			d.UseNumber()
			require(d.Decode(&a.body) == nil && a.body != nil && d.Decode(new(any)) == io.EOF, 422)
		}
		v := fn(a)
		if _, ok := v.(streamed); ok {
			return
		}
		if v == nil {
			w.WriteHeader(204)
			return
		}
		h.Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(v)
	}
}

func (s *service) routes(m *http.ServeMux, fn handler, patterns ...string) {
	for _, p := range patterns {
		method, path, _ := strings.Cut(p, " ")
		m.HandleFunc(method+" /api/v1/"+path, s.serve(fn, false))
	}
}

func (r *Root) Handler(origin, dist string) http.Handler {
	return r.DualHandler(origin, dist, "")
}

// 两个入口共享限流、上传并发和文件锁。只按 TLS 连接选择预设来源。
func (r *Root) DualHandler(origin, dist, lanHost string) http.Handler {
	s := &service{uploadsInFlight: make(chan struct{}, 2), Root: r, origin: origin, path: filepath.Dir(r.marker.Name())}
	if lanHost != "" {
		s.lanOrigin = "https://" + lanHost
	}
	m := http.NewServeMux()
	m.HandleFunc("GET /api/v1/health", s.serve(func(*request) any { return M{"status": "ok"} }, true))
	for _, p := range []string{"sessions", "device-sessions", "device-sessions/refresh"} {
		m.HandleFunc("POST /api/v1/"+p, s.serve((*request).login, true))
	}
	s.routes(m, (*request).sessions, "GET sessions/current", "DELETE sessions/current", "GET device-sessions", "DELETE device-sessions/{device}")
	s.reconcile()
	s.routes(m, func(a *request) any { return contract }, "GET openapi.json")
	s.registerAccounts(m)
	s.registerDrive(m)
	s.registerMedia(m)
	s.registerPhotos(m)
	s.registerBatch(m)
	s.registerStorage(m)
	if dist != "" {
		// 深层前端路由回退到 index.html；未知 API 仍返回 JSON 404，不暴露页面。
		pages := servePages(dist)
		m.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/api/") {
				s.serve(func(*request) any { fail(404); return nil }, true)(w, r)
				return
			}
			pages.ServeHTTP(w, r)
		})
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if lanHost != "" && r.TLS != nil && r.Host != lanHost {
			w.WriteHeader(http.StatusMisdirectedRequest)
			return
		}
		// 样式允许内联：缩略图预览、PDF 与视频播放组件按内容尺寸写 style 属性；
		// 脚本与对象仍然严格限制在同源，不放开 script-src。
		w.Header().Set("Content-Security-Policy", "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; form-action 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'")
		if _, pattern := m.Handler(r); pattern == "" {
			// ServeMux 默认返回纯文本，v1 的未知路由和错误方法也要携带请求号。
			status := 404
			for _, method := range []string{"GET", "POST", "PATCH", "PUT", "DELETE"} {
				probe := r.Clone(r.Context())
				probe.Method = method
				if _, route := m.Handler(probe); route != "" {
					status = 405
					break
				}
			}
			s.serve(func(*request) any { fail(status); return nil }, true)(w, r)
			return
		}
		m.ServeHTTP(w, r)
	})
}
