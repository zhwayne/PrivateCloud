package cloud

import (
	"net"
	"net/http"
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"
)

func createAccount(tx database, username, hash, role string) string {
	id := key()
	// 账户、网盘根触发器与角色必须同时提交。重名不能遗留无主根。
	exec(tx, "insert into account(id,password) values(?,?)", id, hash)
	exec(tx, "insert into account_profile(owner,username,name_key,role) values(?,?,?,?)", id, username, fold(username), role)
	return id
}

// 初始化与普通账号分配使用不同入口。立即写事务保证并发设置只有一次成功。
func (r *Root) initializeAdmin(password string) {
	hash := passwordHash(password)
	write(r.db, func(tx database) any {
		require(find(tx, "select 1 from account limit 1") == nil, 409)
		return createAccount(tx, "admin", hash, "admin")
	})
}

func (a *request) setup() any {
	origin, e := url.Parse(a.origin)
	check(e)
	local := net.ParseIP(origin.Hostname()).IsLoopback()
	if a.Method == "GET" {
		return M{"required": find(a.db, "select 1 from account limit 1") == nil, "local": local}
	}
	require(local && a.originOK() && len(a.Header.Values("Authorization")) == 0, 403)
	a.loginMu.Lock()
	defer a.loginMu.Unlock()
	require(find(a.db, "select 1 from account limit 1") == nil, 409)
	require(len(a.body) == 1, 422)
	a.initializeAdmin(str(a.body["password"]))
	return nil
}

func profile(row M) M {
	return M{"id": row["owner"], "username": row["username"], "role": row["role"], "enabled": row["enabled"] == int64(1)}
}

func (a *request) users() any {
	require(a.role == "admin" && a.device == "", 403)
	if a.Method == "GET" {
		rows := query(a.db, "select * from account_profile order by role,name_key")
		for i, row := range rows {
			rows[i] = profile(row)
		}
		return M{"items": rows}
	}
	// 与密码验证共用锁，防止旧密码校验通过后在重置事务之后签发新会话。
	a.loginMu.Lock()
	defer a.loginMu.Unlock()
	id := a.PathValue("id")
	if a.Method == "POST" {
		name := strings.TrimSpace(str(a.body["username"]))
		require(len(a.body) == 2 && name != "" && utf8.RuneCountInString(name) <= 64 && strings.IndexFunc(name, unicode.IsControl) < 0, 422)
		hash := passwordHash(str(a.body["password"]))
		return write(a.db, func(tx database) any {
			id := createAccount(tx, name, hash, "user")
			return profile(one(tx, "select * from account_profile where owner=?", id))
		})
	}
	require(len(a.body) == 1, 422)
	enabled, toggle := a.body["enabled"].(bool)
	var hash string
	if !toggle {
		hash = passwordHash(str(a.body["password"]))
	}
	return write(a.db, func(tx database) any {
		row := one(tx, "select * from account_profile where owner=?", id)
		require(row["role"] == "user", 403)
		if toggle {
			exec(tx, "update account_profile set enabled=? where owner=?", enabled, id)
		} else {
			exec(tx, "update account set password=? where id=?", hash, id)
		}
		if !toggle || !enabled {
			revokeSessions(tx, id)
		}
		return profile(one(tx, "select * from account_profile where owner=?", id))
	})
}

func revokeSessions(tx database, id string) {
	exec(tx, "update login set revoked=unixepoch(),refresh=null,refresh_until=0 where owner=? and revoked is null", id)
}

func (a *request) changePassword() any {
	require(a.device == "", 403)
	a.loginMu.Lock()
	defer a.loginMu.Unlock()
	old := str(a.body["current_password"])
	require(len(a.body) == 2 && utf8.RuneCountInString(old) <= 256, 422)
	row := one(a.db, "select password from account where id=?", a.owner)
	require(matchesPassword(str(row["password"]), old), 403)
	hash := passwordHash(str(a.body["password"]))
	return write(a.db, func(tx database) any {
		exec(tx, "update account set password=? where id=?", hash, a.owner)
		revokeSessions(tx, a.owner)
		return nil
	})
}

func (s *service) registerAccounts(m *http.ServeMux) {
	for _, method := range []string{"GET", "POST"} {
		m.HandleFunc(method+" /api/v1/setup", s.serve((*request).setup, true))
	}
	s.routes(m, (*request).users, "GET admin/users", "POST admin/users", "PATCH admin/users/{id}")
	s.routes(m, (*request).changePassword, "PUT account/password")
}
