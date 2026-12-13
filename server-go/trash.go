package cloud

import (
	"net/http"
	"sort"
	"strings"
)

// 回收站的统计、整体恢复和批量永久删除。
//
// 危险动作一律先给范围再执行：确认令牌绑定「即将删除的节点集合与版本」，
// 执行期间新增的回收项不会因为令牌相同而被误删。
// 批量范围按选中顶点的完整子树计算，回收站里的子项一并纳入，
// 用户不需要逐个处理，也不会出现「先删父再删子」的中间状态。

const trashTree = "with recursive tree(id) as (select ? union select n.id from node n join tree on n.parent=tree.id where n.owner=?) "

// roots 为空表示整个回收站；否则是选中顶点的并集。
// 两种情况都取完整子树：回收只标记顶点，子项仍挂在树上，
// 统计和删除都必须把它们算进去，否则空间占用会被低估、删除会留下孤儿。
func trashUnion(db database, owner string, roots []string) []M {
	if len(roots) == 0 {
		return query(db, `with recursive tree(id) as (
			select id from node where owner=? and trashed is not null
			union select n.id from node n join tree on n.parent=tree.id where n.owner=?)
			select id,blob,revision,trashed from node where id in tree order by id`, owner, owner)
	}
	seen := map[string]bool{}
	rows := []M{}
	for _, root := range roots {
		for _, r := range query(db, trashTree+"select id,blob,revision,trashed from node where id in tree order by id", root, owner) {
			if k := str(r["id"]); !seen[k] {
				seen[k] = true
				rows = append(rows, r)
			}
		}
	}
	sort.Slice(rows, func(i, j int) bool { return str(rows[i]["id"]) < str(rows[j]["id"]) })
	return rows
}

// 令牌与单项永久删除使用同一组字段，客户端可以用同一套确认语义。
func trashToken(rows []M) string {
	list := make([]any, 0, len(rows))
	for _, r := range rows {
		list = append(list, []any{r["id"], r["blob"], r["revision"], r["trashed"]})
	}
	token, e := fingerprint(list)
	check(e)
	return token
}

// 统计只算去重后的原件大小，多个节点引用同一原件时不会重复计费。
func trashBytes(db database, rows []M) int64 {
	ids := map[string]bool{}
	for _, r := range rows {
		if k := str(r["blob"]); k != "" {
			ids[k] = true
		}
	}
	keys := make([]string, 0, len(ids))
	for k := range ids {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var total int64
	// 分批查询，避免超过 SQLite 的绑定变量上限。
	for i := 0; i < len(keys); i += 400 {
		end := min(i+400, len(keys))
		args := make([]any, 0, end-i)
		for _, k := range keys[i:end] {
			args = append(args, k)
		}
		total += num(one(db, "select coalesce(sum(size),0) b from blob where id in ("+strings.TrimSuffix(strings.Repeat("?,", end-i), ",")+")", args...)["b"])
	}
	return total
}

// 父链完整且未被回收时才能恢复；只查不抛，便于整体恢复时逐项给出结果。
func chainVisible(db database, owner, id string) bool {
	if id == "" {
		return false
	}
	seen := map[string]bool{}
	for p := find(db, nodeSQL+"n.id=?", owner, id); p != nil; p = find(db, nodeSQL+"n.id=?", owner, str(p["parent"])) {
		k := str(p["id"])
		if seen[k] || p["trashed"] != nil {
			return false
		}
		seen[k] = true
		if p["parent"] == nil {
			return true
		}
	}
	return false
}

// 独立删除条目数、子树节点总数和逻辑占用，供界面直接展示，不需要先加载全部条目。
func (a *request) trashSummary() any {
	rows := trashUnion(a.db, a.owner, nil)
	roots := one(a.db, `select count(*) n from node n where n.owner=? and n.trashed is not null`, a.owner)
	return M{"items": num(roots["n"]), "nodes": len(rows), "bytes": trashBytes(a.db, rows)}
}

// 恢复全部回收站顶点。带幂等键，重复提交返回原结果。
// 父链已不存在的条目不会静默丢弃，而是逐项返回失败原因。
func (a *request) trashRestoreAll() any {
	return write(a.db, func(tx database) any {
		return a.once(tx, "trash-restore-all", M{}, func() any {
			// 父项先于子项。独立删除的子项也要恢复，同名冲突只影响自身及其后代。
			roots := query(tx, `with recursive tree(id,depth) as (
 select id,0 from node where owner=? and parent is null
 union all select n.id,t.depth+1 from node n join tree t on n.parent=t.id where n.owner=?)
 select n.id,n.name,n.parent,n.name_key from node n join tree t on n.id=t.id
 where n.trashed is not null order by t.depth,n.trashed desc,n.id`, a.owner, a.owner)
			failed := []M{}
			restored := 0
			for _, r := range roots {
				if !chainVisible(tx, a.owner, str(r["parent"])) || find(tx, "select 1 from node where owner=? and parent=? and name_key=? and trashed is null", a.owner, r["parent"], r["name_key"]) != nil {
					failed = append(failed, M{"id": r["id"], "name": r["name"], "status": 409})
					continue
				}
				exec(tx, "update node set trashed=null,revision=revision+1 where id=?", r["id"])
				restored++
			}
			return M{"restored": restored, "failed": failed}
		})
	})
}

// 请求体里的选中顶点。GET 与 DELETE 作用于整个回收站，不需要请求体。
func (a *request) purgeRoots(tx database) []string {
	if a.Method == http.MethodGet || a.Method == http.MethodDelete {
		return nil
	}
	items, _ := a.body["items"].([]any)
	require(len(items) > 0 && len(items) <= 500, 422)
	roots := make([]string, 0, len(items))
	seen := map[string]bool{}
	for _, v := range items {
		m, ok := v.(M)
		require(ok && str(m["node"]) != "" && num(m["revision"]) > 0, 422)
		n := lookup(tx, a.owner, str(m["node"]))
		require(n["trashed"] != nil, 409)
		// 范围与执行都校验版本，期间被恢复或改动的条目会让执行整体失败并要求重新取范围。
		require(n["revision"] == num(m["revision"]), 412)
		if k := str(m["node"]); !seen[k] {
			seen[k] = true
			roots = append(roots, k)
		}
	}
	return roots
}

// GET /trash/purge-scope 与 POST /trash/scope 返回范围；DELETE /trash 与 POST /trash/purge 凭令牌执行。
func (a *request) trashPurge() any {
	var removed []string
	result := write(a.db, func(tx database) any {
		rows := trashUnion(tx, a.owner, a.purgeRoots(tx))
		token := trashToken(rows)
		if a.Method == http.MethodGet || strings.HasSuffix(a.URL.Path, "/scope") {
			return M{"count": len(rows), "bytes": trashBytes(tx, rows), "confirmation": token}
		}
		require(a.Header.Get("Confirm-Deletion") == token, 412)
		ids := make([]any, 0, len(rows))
		blobs := map[string]bool{}
		for _, r := range rows {
			ids = append(ids, r["id"])
			if k := str(r["blob"]); k != "" {
				blobs[k] = true
			}
		}
		// 父子节点可能跨批次，只在整笔事务提交时检查外键。
		exec(tx, "pragma defer_foreign_keys=on")
		for i := 0; i < len(ids); i += 400 {
			end := min(i+400, len(ids))
			exec(tx, "delete from node where owner=? and id in ("+strings.TrimSuffix(strings.Repeat("?,", end-i), ",")+")",
				append([]any{a.owner}, ids[i:end]...)...)
		}
		for k := range blobs {
			if markUnused(tx, k) {
				removed = append(removed, k)
			}
		}
		return M{"count": len(rows)}
	})
	// 事务提交后才能删除文件，崩溃时由启动恢复继续。
	for _, k := range removed {
		a.finishDelete(k)
	}
	return result
}
