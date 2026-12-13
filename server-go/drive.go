package cloud

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode"

	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"
)

func fold(s string) string { return cases.Fold().String(norm.NFC.String(s)) }
func nameOK(s string) {
	require(strings.TrimSpace(s) != "" && s != "." && s != ".." && len(s) <= 255 && !strings.ContainsAny(s, "/\\") && strings.IndexFunc(s, unicode.IsControl) < 0, 422)
}

func stamp(v any) any {
	if v == nil {
		return nil
	}
	return time.Unix(num(v), 0).UTC().Format("2006-01-02T15:04:05+00:00")
}

func nullable(v string) any {
	if v == "" {
		return nil
	}
	return v
}

func (a *request) once(tx database, scope string, body any, fn func() any) any {
	k := a.Header.Get("Idempotency-Key")
	require(k != "" && len(k) <= 128, 422)
	device := a.device
	if device == "" {
		device = "web"
	}
	scope = device + ":" + scope
	fp, e := fingerprint(body)
	check(e)
	old := find(tx, "select fingerprint,result from replay where owner=? and scope=? and key=?", a.owner, scope, k)
	if old != nil {
		require(old["fingerprint"] == fp, 409)
		var x any
		d := json.NewDecoder(strings.NewReader(str(old["result"])))
		d.UseNumber()
		check(d.Decode(&x))
		return x
	}
	x := fn()
	exec(tx, "insert into replay values(?,?,?,?,?)", a.owner, scope, k, fp, encode(x))
	return x
}

const nodeSQL = "select n.*,b.size,b.digest,b.state from node n left join blob b on b.id=n.blob where n.owner=? and "

func lookup(db database, owner, id string) M { return one(db, nodeSQL+"n.id=?", owner, id) }

// 回收只标记子树顶点，任何业务读取都要检查完整父链。
func visible(db database, owner, id, avoid string, folder bool) M {
	n := lookup(db, owner, id)
	require(!folder || n["blob"] == nil, 409)
	seen := map[string]bool{}
	for p := n; ; p = lookup(db, owner, str(p["parent"])) {
		k := str(p["id"])
		require(!seen[k] && k != avoid, 409)
		seen[k] = true
		require(p["trashed"] == nil, 404)
		if p["parent"] == nil {
			break
		}
	}
	return n
}

func info(n M) M {
	kind := "folder"
	if n["blob"] != nil {
		kind = "file"
	}
	return M{"id": n["id"], "name": n["name"], "parent_id": n["parent"], "kind": kind, "size": n["size"], "sha256": n["digest"], "revision": n["revision"], "available": n["state"] == nil || n["state"] == "ready", "created_at": stamp(n["created"]), "trashed_at": stamp(n["trashed"])}
}

func insertNode(tx database, owner, parent, name string, blob any) string {
	nameOK(name)
	id := key()
	exec(tx, "insert into node(id,owner,parent,name,name_key,blob,created) values(?,?,?,?,?,?,unixepoch())", id, owner, parent, name, fold(name), blob)
	return id
}

// 文件夹始终排在文件之前，与主流网盘一致。
// 排序键统一成可按字节比较的文本：游标分页只比较一个标量，
// 不需要为「目录优先」再引入第二排序键。
const folderFirst = "(case when n.blob is null then '0' else '1' end)"

// 按扩展名划分的文件分类。扩展名是常量，拼接进 SQL 不存在注入风险。
var categoryExt = map[string][]string{
	"image":    {"jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "bmp", "tif", "tiff", "avif", "svg"},
	"video":    {"mp4", "mov", "m4v", "mkv", "avi", "webm", "flv", "wmv", "mpg", "mpeg"},
	"audio":    {"mp3", "wav", "flac", "aac", "m4a", "ogg", "opus", "wma"},
	"document": {"pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "csv", "rtf", "odt", "ods", "odp", "epub"},
	"archive":  {"zip", "tar", "gz", "tgz", "bz2", "7z", "rar"},
}

func categorySQL(category string) string {
	likes := func(list []string) string {
		parts := make([]string, 0, len(list))
		for _, ext := range list {
			parts = append(parts, "lower(n.name) like '%."+ext+"'")
		}
		return strings.Join(parts, " or ")
	}
	if category == "other" {
		all := []string{}
		for _, list := range categoryExt {
			all = append(all, list...)
		}
		return " and n.blob is not null and not (" + likes(all) + ")"
	}
	list, ok := categoryExt[category]
	require(ok, 422)
	return " and n.blob is not null and (" + likes(list) + ")"
}

func (a *request) list() any {
	v := a.URL.Query()
	parent := v.Get("parent_id")
	if parent == "" {
		parent = a.owner
	}
	q := v.Get("q")
	category := v.Get("category")
	trash := strings.HasSuffix(a.URL.Path, "/trash")
	limit := pageLimit(a)
	sort := v.Get("sort")
	if sort == "" {
		sort = "name"
	}
	order := map[string]string{
		"name":    folderFirst + "||n.name_key",
		"created": folderFirst + "||printf('%012d',n.created)||n.name_key",
		"newest":  folderFirst + "||printf('%012d',999999999999-n.created)||n.name_key",
		"size":    folderFirst + "||printf('%016d',coalesce(b.size,-1)+1)||n.name_key",
	}[sort]
	require(order != "", 422)
	args := []any{a.owner}
	sql := nodeSQL
	switch {
	case trash:
		sql += "n.trashed is not null"
	case q != "" || category != "":
		// 搜索与分类都跨整个云盘查找，范围用递归 CTE 固定为「未删除的可见子树」。
		sql += "n.id in (with recursive live(id) as (select ? union select node.id from node join live on node.parent=live.id where owner=? and trashed is null) select id from live) and n.parent is not null"
		args = append(args, a.owner, a.owner)
		if q != "" {
			sql += " and instr(n.name_key,?)>0"
			args = append(args, fold(q))
		}
		if category != "" {
			sql += categorySQL(category)
		}
	default:
		visible(a.db, a.owner, parent, "", true)
		sql += "n.parent=? and n.trashed is null"
		args = append(args, parent)
	}
	ctx, e := fingerprint([]any{a.owner, trash, parent, nullable(q), nullable(category), sort})
	check(e)
	if c := v.Get("cursor"); c != "" {
		require(strings.HasPrefix(c, ctx+"."), 409)
		id := c[65:]
		prev := find(a.db, strings.Replace(sql, "select n.*", "select "+order+" as ordering,n.*", 1)+" and n.id=?", append(args, id)...)
		require(prev != nil, 409)
		sql += " and (" + order + ",n.id)>(?,?)"
		args = append(args, prev["ordering"], id)
	}
	rows := query(a.db, sql+" order by "+order+",n.id limit ?", append(args, limit+1)...)
	var cursor any
	if len(rows) > limit {
		rows = rows[:limit]
		cursor = ctx + "." + str(rows[limit-1]["id"])
	}
	for i, n := range rows {
		rows[i] = info(n)
	}
	return M{"items": rows, "next_cursor": cursor, "root_id": a.owner}
}

func pageLimit(a *request) int {
	s := a.URL.Query().Get("limit")
	if s == "" {
		return 50
	}
	n, e := strconv.Atoi(s)
	require(e == nil && n >= 1 && n <= 200, 422)
	return n
}

func (a *request) change(tx database, id string, rev int64, action string, d M) M {
	parent, name := str(d["parent_id"]), str(d["name"])
	if action == "mkdir" {
		visible(tx, a.owner, parent, "", true)
		return info(lookup(tx, a.owner, insertNode(tx, a.owner, parent, name, nil)))
	}
	n := lookup(tx, a.owner, id)
	if action != "restore" {
		visible(tx, a.owner, id, "", false)
	}
	require(n["parent"] != nil && (n["trashed"] != nil) == (action == "restore"), 409)
	require(n["revision"] == rev, 412)
	switch action {
	case "trash":
		exec(tx, "update node set trashed=unixepoch(),revision=revision+1 where id=?", id)
	case "restore":
		visible(tx, a.owner, str(n["parent"]), "", true)
		exec(tx, "update node set trashed=null,revision=revision+1 where id=?", id)
	case "move":
		if d["parent_id"] == nil {
			parent = str(n["parent"])
		}
		if d["name"] == nil {
			name = str(n["name"])
		}
		nameOK(name)
		visible(tx, a.owner, parent, id, true)
		exec(tx, "update node set parent=?,name=?,name_key=?,revision=revision+1 where id=?", parent, name, fold(name), id)
	case "copy":
		visible(tx, a.owner, parent, id, true)
		var copyTree func(M, string, string) string
		copyTree = func(src M, p, title string) string {
			require(src["blob"] == nil || src["state"] == "ready", 409)
			dest := insertNode(tx, a.owner, p, title, src["blob"])
			for _, child := range query(tx, nodeSQL+"n.parent=? and n.trashed is null", a.owner, src["id"]) {
				copyTree(child, dest, str(child["name"]))
			}
			return dest
		}
		id = copyTree(n, parent, name)
	default:
		fail(422)
	}
	return info(lookup(tx, a.owner, id))
}

func (a *request) modify() any {
	id := a.PathValue("id")
	d := M{"parent_id": a.body["parent_id"], "name": a.body["name"]}
	return write(a.db, func(tx database) any {
		if id == "" {
			return a.once(tx, "mkdir", d, func() any { return a.change(tx, "", 0, "mkdir", d) })
		}
		rev := a.version()
		if strings.HasSuffix(a.URL.Path, "/copies") {
			return a.once(tx, "copy", []any{id, rev, d}, func() any { return a.change(tx, id, rev, "copy", d) })
		}
		return a.change(tx, id, rev, map[string]string{"PATCH": "move", "DELETE": "trash", "POST": "restore"}[a.Method], d)
	})
}

func (a *request) batchItem(i int, it M) (result M) {
	result = M{"index": i, "status": 200}
	defer func() {
		if x := recover(); x != nil {
			f, ok := x.(failure)
			if !ok || f.status >= 500 {
				panic(x)
			}
			result["status"] = f.status
		}
	}()
	result["node"] = write(a.db, func(tx database) any {
		return a.once(tx, fmt.Sprintf("item-%d", i), it, func() any {
			dest, _ := it["destination"].(M)
			action := str(it["action"])
			if action == "move" || action == "copy" {
				require(dest != nil && dest["parent_id"] != nil && dest["name"] != nil, 422)
			}
			return a.change(tx, str(it["node"]), num(it["revision"]), action, dest)
		})
	})
	return
}

func (a *request) actions() any {
	items, _ := a.body["items"].([]any)
	require(len(items) > 0 && len(items) <= 100, 422)
	for _, v := range items {
		m, ok := v.(M)
		require(ok && num(m["revision"]) > 0 && str(m["node"]) != "", 422)
		switch m["action"] {
		case "move", "copy", "trash", "restore":
		default:
			fail(422)
		}
		defaults(m, M{"destination": nil})
	}
	write(a.db, func(tx database) any { return a.once(tx, "batch", M{"items": items}, func() any { return len(items) }) })
	results := []M{}
	for i, v := range items {
		results = append(results, a.batchItem(i, v.(M)))
	}
	return M{"items": results}
}

func (a *request) purge() any {
	id := a.PathValue("id")
	rev := a.version()
	var removed []string
	result := write(a.db, func(tx database) any {
		n := lookup(tx, a.owner, id)
		require(n["trashed"] != nil, 409)
		require(n["revision"] == rev, 412)
		const tree = "with recursive tree(id) as (select ? union select n.id from node n join tree on n.parent=tree.id where n.owner=?) "
		rows := query(tx, tree+"select id,blob,revision,trashed from node where id in tree order by id", id, a.owner)
		list := []any{}
		for _, r := range rows {
			require(r["id"] == id || r["trashed"] == nil, 409)
			list = append(list, []any{r["id"], r["blob"], r["revision"], r["trashed"]})
		}
		token, e := fingerprint(list)
		check(e)
		if a.Method == "GET" {
			return M{"count": len(rows), "confirmation": token}
		}
		require(a.Header.Get("Confirm-Deletion") == token, 412)
		exec(tx, tree+"delete from node where id in tree", id, a.owner)
		for _, r := range rows {
			if k := str(r["blob"]); k != "" && markUnused(tx, k) {
				removed = append(removed, k)
			}
		}
		return nil
	})
	for _, k := range removed {
		a.finishDelete(k)
	}
	return result
}

func (s *service) disk() (int64, int64) {
	var stat syscall.Statfs_t
	check(syscall.Statfs(s.path, &stat))
	unit := diskUnit(stat)
	return int64(stat.Bavail) * unit, int64(stat.Blocks) * unit
}

func (a *request) status() any {
	var lastBackup M
	if a.role == "admin" {
		lastBackup = find(a.db, "select * from backup_record order by snapshot desc limit 1")
	}
	free, total := a.disk()
	return M{"free": free, "total": total, "low_space": free < 1<<30, "storage_issues": a.issues, "backup": lastBackup, "scans": query(a.db, "select device,epoch,sequence,completed,json_extract(manifest,'$.access') access,json_extract(manifest,'$.failures') failures,json_extract(manifest,'$.unread') unread from batch b where owner=? and sequence=(select max(sequence) from batch x where x.device=b.device and x.epoch=b.epoch)", a.owner)}
}

func (s *service) registerDrive(m *http.ServeMux) {
	s.routes(m, (*request).status, "GET status")
	s.routes(m, (*request).driveExport, "GET node-export")
	s.routes(m, (*request).list, "GET nodes", "GET trash")
	s.routes(m, func(a *request) any { return info(visible(a.db, a.owner, a.PathValue("id"), "", false)) }, "GET nodes/{id}")
	s.routes(m, (*request).modify, "POST nodes", "PATCH nodes/{id}", "DELETE nodes/{id}", "POST nodes/{id}/copies", "POST trash/{id}/restore")
	s.routes(m, (*request).actions, "POST node-actions")
	s.routes(m, (*request).purge, "GET trash/{id}/scope", "DELETE trash/{id}")
	s.routes(m, (*request).trashSummary, "GET trash/summary")
	s.routes(m, (*request).trashRestoreAll, "POST trash/restore-all")
	s.routes(m, (*request).trashPurge, "GET trash/purge-scope", "DELETE trash", "POST trash/scope", "POST trash/purge")
}
