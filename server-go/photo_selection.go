package cloud

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"
)

// 选择是声明式的：作用域内全选、若干范围或单个资产，再减去若干例外。
// 客户端始终只持有这份描述，不持有资产列表，因此跨日期分组、跨分页、
// 未加载区域和缓存回收都不会改变实际选中的集合；最终成员由服务端解析。
type selection struct {
	Inverted bool   `json:"inverted,omitempty"`
	All      bool   `json:"all"`
	Plus     []term `json:"plus"`
	Minus    []term `json:"minus"`
}

// 三种基本条件互斥：单个资产、当前排序内的键区间、按拍摄时间的区间。
// 键区间用列表里的顺序键表示，所以跨分页连续选择不需要提前加载中间资产。
// 键用指针区分「没有这个字段」和「字段为空串」：没有拍摄时间的资产顺序键就是空串，
// 它们排在时间轴末尾，框选或一次点中两张这类资产时自然形成 [空串, 空串] 区间。
type term struct {
	ID   string  `json:"id,omitempty"`
	Lo   *string `json:"lo,omitempty"`
	Hi   *string `json:"hi,omitempty"`
	From int64   `json:"from,omitempty"`
	To   int64   `json:"to,omitempty"`
}

const maxTerms = 2000

// 顺序键与列表排序使用同一表达式：按时间轴为拍摄时间文本，按相册为位置。
// 客户端拿到的 order_key 可以直接用于选择，不需要知道底层排序方式。
func (a *request) assetKey(q url.Values) string {
	if q.Get("trash") == "1" && q.Get("precise") == "1" {
		return "printf('%012d',a.trashed)"
	}
	if q.Get("album") != "" && q.Get("precise") == "1" {
		return "printf('%020d',9223372036854775807-m.position)"
	}
	if q.Get("album") != "" {
		return "printf('%010d',m.position)"
	}
	return captured
}

func decodeSelection(raw any) *selection {
	// 查询参数里没有 sel 表示整段作用域；请求体里没有 selection 走旧版排除项路径。
	if v, ok := raw.(string); ok {
		if v == "" {
			return nil
		}
	} else if raw == nil {
		return nil
	}
	var s selection
	text := encode(raw)
	// 查询参数里是 JSON 文本，请求体里是已解码的对象，两者都按同一结构严格校验。
	if v, ok := raw.(string); ok {
		text = v
	}
	d := json.NewDecoder(strings.NewReader(text))
	d.DisallowUnknownFields()
	require(d.Decode(&s) == nil, 422)
	require(len(s.Plus) <= maxTerms && len(s.Minus) <= maxTerms, 422)
	for _, list := range [][]term{s.Plus, s.Minus} {
		for _, t := range list {
			keyed := t.Lo != nil && t.Hi != nil && *t.Lo <= *t.Hi && t.From == 0 && t.To == 0
			// 一个条件只表达一件事，混填会被当成越界范围静默放大。
			require(
				(t.ID != "" && t.Lo == nil && t.Hi == nil && t.From == 0 && t.To == 0) ||
					(t.ID == "" && keyed) ||
					(t.ID == "" && t.Lo == nil && t.Hi == nil && t.From > 0 && t.To > 0 && t.From < t.To),
				422)
			require(len(t.ID) <= 64, 422)
			if keyed {
				require(len(*t.Lo) <= 112 && len(*t.Hi) <= 112 && strings.Contains(*t.Lo, "!") == strings.Contains(*t.Hi, "!"), 422)
			}
		}
	}
	return &s
}

// 返回不带前缀的 SQL 条件；全选且无例外时返回空串，调用方按恒真处理。
func (s *selection) where(key string) (string, []any) {
	if s == nil {
		return "", nil
	}
	var parts []string
	var args []any
	if s.All {
		parts = append(parts, "1")
	}
	appendTerms := func(terms []term) []string {
		var clauses []string
		var ids []string
		for _, t := range terms {
			if t.ID != "" {
				ids = append(ids, t.ID)
				continue
			}
			q, v := t.where(key)
			clauses = append(clauses, q)
			args = append(args, v...)
		}
		if len(ids) > 0 {
			clauses = append(clauses, "a.id in (select value from json_each(?))")
			args = append(args, encode(ids))
		}
		return clauses
	}
	parts = append(parts, appendTerms(s.Plus)...)
	if len(parts) == 0 {
		// 没有正选条件时结果必为空，例外项无从生效。
		if s.Inverted {
			return "1", nil
		}
		return "0", nil
	}
	cond := "(" + strings.Join(parts, " or ") + ")"
	if len(s.Minus) > 0 {
		m := appendTerms(s.Minus)
		// 例外优先：范围与单个资产的组合只要命中排除项就不选中。
		cond += " and not (" + strings.Join(m, " or ") + ")"
	}
	if s.Inverted {
		cond = "not (" + cond + ")"
	}
	return cond, args
}

func (t term) where(key string) (string, []any) {
	switch {
	case t.ID != "":
		return "a.id=?", []any{t.ID}
	case t.From > 0:
		// 时间是半开区间，与列表筛选一致；换算成与库里相同的文本格式后可用同一索引。
		return captured + ">=? and " + captured + "<?",
			[]any{iso(time.Unix(t.From, 0).UTC(), "-07:00"), iso(time.Unix(t.To, 0).UTC(), "-07:00")}
	default:
		// 新客户端以 ID 消除相同时间的排序歧义，旧客户端仍可提交纯时间区间。
		if strings.Contains(*t.Lo, "!") {
			key = "(" + key + "||'!'||a.id)"
		}
		return key + ">=? and " + key + "<=?", []any{*t.Lo, *t.Hi}
	}
}

// 按稳定顺序流式摘要成员 ID 和版本，防止等量替换绕过确认。
// 快照固定的是作用域成员，不随选择变化，提交时用它拦截期间新增或删除的资产。
func (a *request) selectionState(db database, sel *selection) (int, string) {
	sql, args, _ := a.assetFilter(db)
	cond, selArgs := sel.where(a.assetKey(a.URL.Query()))
	if cond == "" {
		cond = "1"
	}
	rows, err := db.Query("select a.id,a.revision,case when "+cond+" then 1 else 0 end"+sql+" order by a.id", append(selArgs, args...)...)
	check(err)
	defer rows.Close()
	clean := a.URL.Query()
	clean.Del("sel")
	h := sha256.New()
	fmt.Fprintln(h, clean.Encode())
	var count int
	for rows.Next() {
		var id string
		var rev int64
		var selected int
		check(rows.Scan(&id, &rev, &selected))
		fmt.Fprintf(h, "%q %d\n", id, rev)
		count += selected
	}
	check(rows.Err())
	return count, fmt.Sprintf("%x", h.Sum(nil))
}

// 作用域成员在事务内物化一次，统计、执行和影响行数校验因此针对同一集合。
func (a *request) materializeSelection(tx database, sel *selection) int64 {
	sql, args, _ := a.assetFilter(tx)
	cond, selArgs := sel.where(a.assetKey(a.URL.Query()))
	if cond == "" {
		cond = "1"
	}
	exec(tx, "drop table if exists photo_scope")
	exec(tx, "create temp table photo_scope as select a.id id,"+a.assetKey(a.URL.Query())+" k"+sql+" and ("+cond+")",
		append(args, selArgs...)...)
	return num(one(tx, "select count(*) n from photo_scope")["n"])
}

const selectionMembers = "select id from photo_scope"

// 所有动作都在一条语句或一组固定语句里完成，不按资产逐条回源。
// 返回实际处理数量与提交后才能删除的原件，影响数不符时整个事务回滚。
func (a *request) runSelection(tx database, sel *selection, action, dest string, revision int64) (int64, []string) {
	total := a.materializeSelection(tx, sel)
	require(total > 0, 422)
	var garbage []string
	m := selectionMembers
	switch action {
	case "trash", "restore":
		// 软删除只推进资产与相关相册版本，成员和原件保留。
		exec(tx, "update collection set revision=revision+1 where owner=? and id in (select album from member where asset in ("+m+"))", a.owner)
		n := exec(tx, "update asset set trashed=case when ? then unixepoch() else 0 end,revision=revision+1 where owner=? and id in ("+m+")", action == "trash", a.owner)
		require(n == total, 412)
	case "purge":
		require(find(tx, "select 1 from photo_scope p join asset a on a.id=p.id where a.trashed=0 limit 1") == nil, 409)
		// 未发布批次里的暂存资源仍可能在提交后绑定这些资产，必须阻止。
		require(find(tx, `select 1 from resource r join batch b on b.id=r.batch
 join asset a on a.source=b.device||':'||b.epoch and a.local_id=r.local_id
 where a.id in (`+m+`) and b.sequence is null and r.asset is null limit 1`) == nil, 409)
		exec(tx, "drop table if exists photo_blob")
		exec(tx, "create temp table photo_blob as select distinct blob from resource where asset in ("+m+")")
		exec(tx, "update collection set revision=revision+1 where owner=? and id in (select album from member where asset in ("+m+"))", a.owner)
		exec(tx, "delete from member where asset in ("+m+")")
		exec(tx, "delete from resource where asset in ("+m+")")
		n := exec(tx, "update asset set trashed=-1,hidden=0,archived=0,metadata='{}',taken=null,adjusted_taken=null,caption='',favorite=0,revision=revision+1 where owner=? and id in ("+m+")", a.owner)
		require(n == total, 412)
		// 与单独永久删除一致：仍被其他版本或节点引用的原件只标记，不进入删除队列。
		exec(tx, `update blob set state='deleting' where state='ready' and id in (select blob from photo_blob)
 and not exists(select 1 from node n where n.blob=blob.id) and not exists(select 1 from resource r where r.blob=blob.id)`)
		for _, r := range query(tx, "select b.id from photo_blob p join blob b on b.id=p.blob where b.state='deleting'") {
			garbage = append(garbage, str(r["id"]))
		}
		exec(tx, "drop table photo_blob")
	case "set_taken", "reset_taken":
		var adjusted any
		if action == "set_taken" {
			t, err := time.Parse(time.RFC3339Nano, str(a.body["taken"]))
			require(err == nil && t.UTC().Year() > 0 && t.UTC().Year() <= 9999, 422)
			adjusted = iso(t.UTC(), "-07:00")
		}
		n := exec(tx, "update asset set adjusted_taken=?,revision=revision+1 where owner=? and id in ("+m+")", adjusted, a.owner)
		require(n == total, 412)
	case "favorite", "unfavorite":
		n := exec(tx, "update asset set favorite=?,revision=revision+1 where owner=? and id in ("+m+")", action == "favorite", a.owner)
		require(n == total, 412)
	case "archive", "unarchive":
		n := exec(tx, "update asset set archived=?,revision=revision+1 where owner=? and id in ("+m+")", action == "archive", a.owner)
		require(n == total, 412)
	case "hide", "unhide":
		exec(tx, "update collection set revision=revision+1 where owner=? and id in (select album from member where asset in ("+m+"))", a.owner)
		n := exec(tx, "update asset set hidden=?,revision=revision+1 where owner=? and id in ("+m+")", action == "hide", a.owner)
		require(n == total, 412)
	case "add":
		album := a.collection(tx, dest, "album", true)
		require(num(album["revision"]) == revision, 412)
		base := nextIn(tx, "select coalesce(max(position),-1)+1 n from member where album=?", dest)
		require(base+total-1 <= maxPosition, 409)
		// 已在相册内的成员保持原位置，其余按当前列表顺序追加到末尾。
		exec(tx, `insert into member(album,asset,position)
 select ?,p.id,?-1+row_number() over (order by p.k,p.id)
 from photo_scope p where not exists(select 1 from member x where x.album=? and x.asset=p.id)`, dest, base, dest)
		exec(tx, "update collection set revision=revision+1 where id=?", dest)
	case "remove":
		album := a.collection(tx, dest, "album", true)
		if revision > 0 {
			require(num(album["revision"]) == revision, 412)
		}
		n := exec(tx, "delete from member where album=? and asset in ("+m+")", dest)
		require(n == total, 412)
		exec(tx, "update collection set revision=revision+1 where id=?", dest)
	default:
		fail(422)
	}
	exec(tx, "drop table photo_scope")
	return total, garbage
}

// 选中资产的当前版本原件总字节。回收站需要展示可释放的占用，
// 只在回收站作用域内计算，避免时间轴上的高频统计多一次全表聚合。
func (a *request) selectionBytes(db database, sel *selection) int64 {
	sql, args, _ := a.assetFilter(db)
	cond, selArgs := sel.where(a.assetKey(a.URL.Query()))
	if cond == "" {
		cond = "1"
	}
	from, tail, _ := strings.Cut(sql, "where")
	row := one(db, "select coalesce(sum(r.size),0) b"+from+"join resource r on r.asset=a.id and r.version=a.version where "+tail+" and ("+cond+")",
		append(args, selArgs...)...)
	return num(row["b"])
}

func (a *request) photoSelection() any {
	q, err := url.ParseQuery(a.URL.RawQuery)
	require(err == nil, 422)
	// 未识别条件不能静默退化为整库操作。
	for name, values := range q {
		require(len(values) == 1, 422)
		switch name {
		case "album", "q", "kind", "subtype", "source", "near", "min_bytes", "min_pixels", "extension", "from", "until", "sel":
			require(values[0] != "", 422)
		case "trash", "favorite", "hidden", "archived", "duplicates", "unfiled", "precise":
			require(values[0] == "1", 422)
		case "sort":
			require(values[0] == "asc" || values[0] == "desc", 422)
		default:
			fail(422)
		}
	}
	if a.URL.Path == "/api/v1/photo-selection/export" {
		// 回收站只允许预览：导出会把已删除的原件交给客户端，与恢复语义冲突。
		require(q.Get("trash") != "1", 422)
		return a.selectionExport(decodeSelection(q.Get("sel")))
	}
	if a.Method == http.MethodGet {
		sel := decodeSelection(q.Get("sel"))
		count, token := a.selectionState(a.db, sel)
		result := M{"count": count, "snapshot": token}
		if q.Get("trash") == "1" {
			result["bytes"] = a.selectionBytes(a.db, sel)
		}
		return result
	}
	d := a.body
	var garbage []string
	result := write(a.db, func(tx database) any {
		return a.once(tx, "photo-selection", []any{q.Encode(), d}, func() any {
			sel := decodeSelection(d["selection"])
			if sel == nil {
				// v1 客户端只提交作用域与排除项，等价于全选后剔除这些资产。
				sel = &selection{All: true}
				if raw := d["exclude"]; raw != nil {
					excluded, ok := raw.([]any)
					require(ok, 422)
					for _, id := range excluded {
						require(str(id) != "" && len(str(id)) <= 64, 422)
						sel.Minus = append(sel.Minus, term{ID: str(id)})
					}
				}
			}
			action, trash, scope := str(d["action"]), q.Get("trash") == "1", q.Get("album")
			switch action {
			case "set_taken", "reset_taken", "trash", "favorite", "unfavorite", "archive", "unarchive", "hide", "unhide":
				require(!trash, 422)
			case "restore", "purge":
				require(trash, 422)
			case "remove":
				require(scope != "", 422)
				d["target"] = scope
			case "create_album":
				require(!trash, 422)
			case "add":
				require(!trash && str(d["target"]) != "", 422)
			default:
				fail(422)
			}
			// 先核对作用域成员再核对数量：数量不符说明选择已过期，不能缩小范围执行。
			_, token := a.selectionState(tx, sel)
			require(token == str(d["snapshot"]), 412)
			var revision int64
			if d["target_revision"] != nil {
				revision = num(d["target_revision"])
			}
			target := str(d["target"])
			response := M{}
			if action == "create_album" {
				target = a.newRootAlbum(tx, str(d["title"]))
				response["album"] = target
				revision = 1
				action = "add"
			}
			total, removed := a.runSelection(tx, sel, action, target, revision)
			require(num(d["count"]) == total, 412)
			garbage = removed
			response["count"] = total
			return response
		})
	})
	// 提交后才能清理文件，崩溃时由启动恢复继续。
	for _, id := range garbage {
		a.finishDelete(id)
	}
	return result
}

// 下载不经过浏览器逐条请求：作用域与选择在这里解析成一张清单，按 zip 流式输出。
func (a *request) selectionExport(sel *selection) any {
	sql, args, _ := a.assetFilter(a.db)
	cond, selArgs := sel.where(a.assetKey(a.URL.Query()))
	if cond == "" {
		cond = "1"
	}
	// 相册作用域带成员连接，必须先把它放进 from 再补资源连接。
	from, tail, _ := strings.Cut(sql, "where")
	rows := query(a.db, `select r.name,r.blob,a.id asset`+from+`join resource r on r.asset=a.id and r.version=a.version
 join blob b on b.id=r.blob and b.state='ready' where `+tail+` and (`+cond+`)`, append(args, selArgs...)...)
	// 单次响应最多打包二十万条资源，超过时要求先缩小范围，避免一次请求占用过长时间。
	require(len(rows) <= 200000, 422)
	return a.streamArchive("photos", rows)
}

// 下载前校验整份清单，不能跳过无权访问或已被回收的文件。
func (a *request) driveExport() any {
	ids := a.URL.Query()["id"]
	require(len(ids) > 0 && len(ids) <= 10000, 422)
	rows := make([]M, 0, len(ids))
	for _, id := range ids {
		n := visible(a.db, a.owner, id, "", false)
		require(n["blob"] != nil && n["state"] == "ready", 409)
		rows = append(rows, M{"name": n["name"], "asset": id, "blob": n["blob"]})
	}
	return a.streamArchive("files", rows)
}
func (a *request) streamArchive(prefix string, rows []M) any {
	h := a.w.Header()
	name := prefix + "-" + time.Now().Format("20060102-1504") + ".zip"
	h.Set("Content-Type", "application/zip")
	h.Set("Content-Disposition", "attachment; filename*=UTF-8''"+strings.ReplaceAll(url.QueryEscape(name), "+", "%20"))
	h.Set("Cache-Control", "no-store")
	a.w.WriteHeader(200)
	z := zip.NewWriter(a.w)
	used := map[string]bool{}
	for _, r := range rows {
		f := a.original(a.owner, str(r["blob"]))
		entry := path.Base(strings.ReplaceAll(str(r["name"]), "\\", "/"))
		if entry == ".." || entry == "." || entry == "/" || entry == "" {
			entry = str(r["asset"])
		}
		ext := path.Ext(entry)
		for i, base := 1, strings.TrimSuffix(entry, ext); used[entry]; i++ {
			entry = fmt.Sprintf("%s-%d%s", base, i, ext)
		}
		used[entry] = true
		// 照片与视频本身已压缩，直接存储可以省下无意义的 CPU 和等待。
		w, e := z.CreateHeader(&zip.FileHeader{Name: entry, Method: zip.Store, Modified: time.Now()})
		if e == nil {
			_, e = io.Copy(w, f)
		}
		f.Close()
		if e != nil {
			panic(http.ErrAbortHandler)
		}
	}
	if e := z.Close(); e != nil {
		panic(http.ErrAbortHandler)
	}
	return streamed{}
}
