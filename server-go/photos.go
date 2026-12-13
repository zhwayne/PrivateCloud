package cloud

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"
)

func assetInfo(r M) M {
	var meta M
	check(json.Unmarshal([]byte(str(r["metadata"])), &meta))
	r["metadata"] = meta
	r["original_taken"] = r["taken"]
	if r["adjusted_taken"] != nil {
		r["taken"] = r["adjusted_taken"]
	}
	return r
}

func (a *request) collection(tx database, id, kind string, edit bool) M {
	r := one(tx, "select * from collection where owner=? and id=? and kind=?", a.owner, id, kind)
	require(!edit || r["source"] == "cloud:"+a.owner, 403)
	return r
}

// 列表、跨页全选预览和提交共用相同的账户边界与筛选条件。
const captured = "coalesce(a.adjusted_taken,a.taken,'')"

func (a *request) assetFilter(db database) (string, []any, string) {
	q := a.URL.Query()
	album := q.Get("album")
	sql := " from asset a "
	// 与 library_visible 索引和分页游标使用同一表达式，未知时间在倒序末尾。
	order := captured
	args := []any{}
	if album != "" {
		a.collection(db, album, "album", false)
		sql += "join member m on m.asset=a.id and m.album=? "
		args = append(args, album)
		order = "-m.position"
	}
	sql += "where a.owner=?"
	args = append(args, a.owner)
	if q.Get("trash") == "1" {
		require(album == "", 422)
		sql += " and a.trashed>0"
		order = "a.trashed"
	} else {
		sql += " and a.trashed=0"
		if q.Get("hidden") == "1" {
			require(album == "", 422)
			sql += " and a.hidden=1"
		} else {
			sql += " and a.hidden=0"
		}
		if q.Get("archived") == "1" {
			sql += " and a.archived=1"
		} else if album == "" && q.Get("favorite") != "1" && q.Get("hidden") != "1" && q.Get("q") == "" && q.Get("source") == "" && q.Get("duplicates") != "1" {
			sql += " and a.archived=0"
		}
	}
	if q.Get("favorite") == "1" {
		sql += " and a.favorite=1"
	}
	if subtype := q.Get("subtype"); subtype != "" {
		require(subtype == "screenshot" || subtype == "panorama" || subtype == "burst", 422)
		sql += " and json_type(a.metadata,?)='true'"
		args = append(args, "$."+subtype)
	}
	if raw := q.Get("min_pixels"); raw != "" {
		n, err := strconv.ParseInt(raw, 10, 64)
		require(err == nil && n > 0, 422)
		sql += ` and json_type(a.metadata,'$.width')='integer' and json_type(a.metadata,'$.height')='integer'
 and json_extract(a.metadata,'$.width')*json_extract(a.metadata,'$.height')>=?`
		args = append(args, n)
	}
	if raw := q.Get("near"); raw != "" {
		lat, lon, ok := strings.Cut(raw, ",")
		y, e1 := strconv.ParseFloat(strings.TrimSpace(lat), 64)
		x, e2 := strconv.ParseFloat(strings.TrimSpace(lon), 64)
		require(ok && e1 == nil && e2 == nil && y >= -90 && y <= 90 && x >= -180 && x <= 180, 422)
		// 以经纬度窗口检索，跨越国际日期变更线时也纳入另一侧。
		sql += ` and json_type(a.metadata,'$.latitude') in ('integer','real') and json_type(a.metadata,'$.longitude') in ('integer','real')
 and abs(json_extract(a.metadata,'$.latitude')-?)<=0.1
 and (abs(json_extract(a.metadata,'$.longitude')-?)<=0.1 or abs(json_extract(a.metadata,'$.longitude')-?)>=359.9)`
		args = append(args, y, x, x)
	}
	if src := q.Get("source"); src != "" {
		sql += " and a.source=?"
		args = append(args, src)
	}
	if raw := q.Get("min_bytes"); raw != "" {
		n, err := strconv.ParseInt(raw, 10, 64)
		require(err == nil && n >= 0, 422)
		sql += " and (select sum(r.size) from resource r where r.asset=a.id and r.version=a.version)>=?"
		args = append(args, n)
	}
	if ext := q.Get("extension"); ext != "" {
		sql += " and exists(select 1 from resource r where r.asset=a.id and r.version=a.version and lower(substr(r.name,-length(?)))=lower(?))"
		args = append(args, "."+ext, "."+ext)
	}
	if q.Get("duplicates") == "1" {
		require(q.Get("trash") != "1", 422)
		// 仅比较本人在库资产。保留资源角色和重复次数，实况静帧相同并不足以判重。
		sql += ` and a.id in (select id from (
 select id,count(*) over(partition by kind,signature) copies from (
 select x.id,x.kind,json_group_array(json_array(r.role,r.digest,r.size) order by r.role,r.digest,r.size) signature
 from asset x join resource r on r.asset=x.id and r.version=x.version
 where x.owner=? and x.trashed=0 and x.hidden=? group by x.id
 )) where copies>1)`
		args = append(args, a.owner, q.Get("hidden") == "1")
	}
	if kind := q.Get("kind"); kind != "" {
		require(kind == "photo" || kind == "video" || kind == "live" || kind == "raw", 422)
		sql += " and a.kind=?"
		args = append(args, kind)
	}
	if q.Get("unfiled") == "1" {
		sql += " and not exists(select 1 from member m join collection c on c.id=m.album where m.asset=a.id and c.owner=a.owner and c.source='cloud:'||a.owner)"
	}
	if name := strings.TrimSpace(q.Get("q")); name != "" {
		sql += " and (instr(lower(a.caption),lower(?))>0 or exists(select 1 from resource r where r.asset=a.id and r.version=a.version and instr(lower(r.name),lower(?))>0))"
		args = append(args, name, name)
	}
	// 客户端将本地日界换成 UTC 秒；半开区间包含结束日前的所有小数秒。
	start, end := q.Get("from"), q.Get("until")
	if end != "" && start == "" {
		sql += " and " + captured + ">''"
	}
	require(start == "" || end == "" || start < end, 422)
	for i, bound := range []string{start, end} {
		if bound != "" {
			t, err := time.Parse(time.RFC3339, bound)
			require(err == nil && t.UTC().Format(time.RFC3339) == bound, 422)
			sql += " and " + captured + " " + []string{">=", "<"}[i] + " ?"
			args = append(args, strings.TrimSuffix(bound, "Z"))
		}
	}
	return sql, args, order
}

func (a *request) timeline() any {
	q := a.URL.Query()
	limit := pageLimit(a)
	sql, args, order := a.assetFilter(a.db)
	dir, cmp := " desc", "<"
	require(q.Get("sort") == "" || q.Get("sort") == "asc" || q.Get("sort") == "desc", 422)
	if q.Get("sort") == "asc" {
		dir, cmp = " asc", ">"
	}
	if c := q.Get("cursor"); c != "" {
		last := find(a.db, "select "+order+" v"+sql+" and a.id=?", append(args, c)...)
		require(last != nil, 409)
		// SQLite 对表达式索引的元组比较可能从首行扫描，额外指定首列界限以定位深页。
		if order == captured {
			sql += " and " + captured + cmp + "=?"
			args = append(args, last["v"])
		}
		sql += " and (" + order + ",a.id)" + cmp + "(?,?)"
		args = append(args, last["v"], c)
	}
	// 跳转按顺序键直接定位，不需要逐页加载到目标日期；相册内按位置排序，跳转没有意义。
	if s := q.Get("seek"); s != "" && q.Get("cursor") == "" {
		require(len([]rune(q.Get("album"))) == 0 && len([]rune(s)) <= 40, 422)
		sql += " and " + order + cmp + "=?"
		args = append(args, s)
	}
	rows := query(a.db, "select a.*,"+a.assetKey(q)+" order_key"+sql+" order by "+order+dir+",a.id"+dir+" limit ?", append(args, limit+1)...)
	var cursor any
	if len(rows) > limit {
		rows = rows[:limit]
		cursor = rows[limit-1]["id"]
	}
	for _, r := range rows {
		assetInfo(r)
	}
	return M{"next_cursor": cursor, "items": rows}
}

func (a *request) asset() any {
	id := a.PathValue("id")
	const get = "select * from asset where owner=? and id=? and trashed=0"
	if a.Method == "PATCH" {
		v, ok := a.body["favorite"].(bool)
		caption, edit := a.body["caption"].(string)
		require((ok || edit && len([]rune(caption)) <= 2048) && len(a.body) == 1, 422)
		return write(a.db, func(tx database) any {
			require(one(tx, get, a.owner, id)["revision"] == a.version(), 412)
			if edit {
				exec(tx, "update asset set caption=?,revision=revision+1 where id=?", caption, id)
			} else {
				exec(tx, "update asset set favorite=?,revision=revision+1 where id=?", v, id)
			}
			return assetInfo(one(tx, get, a.owner, id))
		})
	}
	if strings.HasSuffix(a.URL.Path, "/preview") {
		// 回收站仅提供归属校验后的预览，下载原件前必须恢复。
		row := one(a.db, "select version from asset where owner=? and id=? and trashed>=0", a.owner, id)
		r := one(a.db, "select r.blob from resource r join blob b on b.id=r.blob where r.asset=? and r.version=? and b.state='ready' order by case when role='photo' then 0 when media_type like 'image/%' then 1 else 2 end,position limit 1", id, row["version"])
		return a.preview(str(r["blob"]), false)
	}
	row := assetInfo(one(a.db, get, a.owner, id))
	row["resources"] = query(a.db, "select r.id,r.version,r.resource_key,r.name,r.role,r.size,r.digest sha256,r.media_type,r.position,b.state from resource r join blob b on b.id=r.blob where r.asset=? order by r.version desc,r.position", id)
	albums := []any{}
	for _, r := range query(a.db, "select album from member where asset=?", id) {
		albums = append(albums, r["album"])
	}
	row["albums"] = albums
	return row
}

func (a *request) resource() any {
	// 暂存资源没有 asset 外键，必须通过已发布资产校验所有者。
	n := one(a.db, "select r.* from resource r join asset a on a.id=r.asset where r.id=? and a.owner=? and a.trashed=0", a.PathValue("id"), a.owner)
	if strings.HasSuffix(a.URL.Path, "/content") {
		return a.download(n)
	}
	return a.preview(str(n["blob"]), false)
}

func treeCheck(tx database, source string) {
	parents := map[string]string{}
	for _, r := range query(tx, "select id,parent from collection where source=?", source) {
		parents[str(r["id"])] = str(r["parent"])
	}
	done := map[string]bool{}
	for id := range parents {
		chain := map[string]bool{}
		for id != "" && !done[id] {
			require(!chain[id], 409)
			chain[id] = true
			id = parents[id]
		}
		for k := range chain {
			done[k] = true
		}
	}
}

func member(tx database, album, asset string, pos int64, remove bool) {
	if remove {
		exec(tx, "delete from member where album=? and asset=?", album, asset)
		return
	}
	exec(tx, "insert into member values(?,?,?) on conflict(album,asset) do update set position=excluded.position", album, asset, pos)
}

const maxPosition = 2147483647

func position(m M) int64 {
	n := num(m["position"])
	require(n >= 0 && n <= maxPosition, 422)
	return n
}

// 未显式给出位置时追加到末尾。客户端无法得知当前最大位置，固定传 0 会让成员互相覆盖顺序。
func nextIn(tx database, q string, args ...any) int64 {
	n := num(one(tx, q, args...)["n"])
	// 位置耗尽时拒绝追加，仍允许显式改序腾出位置。
	require(n <= maxPosition, 409)
	return n
}

func defaults(m, values M) {
	for k, v := range values {
		if _, ok := m[k]; !ok {
			m[k] = v
		}
	}
}

func (a *request) newRootAlbum(tx database, title string) string {
	title = strings.TrimSpace(title)
	require(title != "" && len([]rune(title)) <= 512, 422)
	src := "cloud:" + a.owner
	pos := nextIn(tx, "select coalesce(max(position),-1)+1 n from collection where source=? and parent is null", src)
	id := key()
	exec(tx, "insert into collection(id,owner,source,local_id,kind,title,position) values(?,?,?,?,'album',?,?)", id, a.owner, src, id, title, pos)
	return id
}

func (a *request) collections() any {
	kind := "album"
	if strings.HasPrefix(a.URL.Path, "/api/v1/album-folders") {
		kind = "folder"
	}
	id, asset := a.PathValue("id"), a.PathValue("asset")
	src := "cloud:" + a.owner
	if a.Method == "GET" {
		return a.albumList(kind, id)
	}
	return write(a.db, func(tx database) any {
		if a.Method == "POST" && id != "" {
			title := strings.TrimSpace(str(a.body["title"]))
			require(title != "" && len([]rune(title)) <= 512, 422)
			rev := a.version()
			return a.once(tx, "copy-album", []any{id, rev, title}, func() any {
				require(a.collection(tx, id, "album", false)["revision"] == rev, 412)
				copyID := a.newRootAlbum(tx, title)
				exec(tx, "insert into member select ?,m.asset,m.position from member m join asset a on a.id=m.asset where m.album=? and a.trashed=0 and a.hidden=0", copyID, id)
				return a.collection(tx, copyID, "album", true)
			})
		}
		var current M
		if id != "" {
			current = a.collection(tx, id, kind, true)
			require(current["revision"] == a.version(), 412)
		}
		if a.Method == "DELETE" && asset == "" && strings.HasSuffix(a.URL.Path, "/cover") {
			exec(tx, "delete from album_cover where album=?", id)
			exec(tx, "update collection set revision=revision+1 where id=?", id)
			return nil
		}
		if asset != "" {
			one(tx, "select id from asset where owner=? and id=? and trashed=0", a.owner, asset)
			var pos int64
			if a.Method == "PUT" {
				if a.body["position"] != nil {
					pos = position(a.body)
					makeRoom(tx, id, pos, 1, map[string]bool{asset: true})
				} else {
					pos = nextIn(tx, "select coalesce(max(position),-1)+1 n from member where album=?", id)
				}
			}
			member(tx, id, asset, pos, a.Method == "DELETE")
			exec(tx, "update collection set revision=revision+1 where id=?", id)
			return a.collection(tx, id, kind, true)
		}
		if a.Method == "DELETE" {
			require(find(tx, "select 1 from collection where parent=?", id) == nil, 409)
			exec(tx, "delete from collection where id=?", id)
			return nil
		}
		d := a.body
		require(d != nil, 422)
		// v1 旧客户端用省略 parent 表示移回根目录。
		defaults(d, M{"parent": nil})
		require(
			(len(d) == 2 || len(d) == 3 && d["position"] != nil) && strings.TrimSpace(str(d["title"])) != "" &&
				len([]rune(str(d["title"]))) <= 512, 422)
		// 省略 position 时新建追加到末尾、编辑保持原位置，不能把两者都当成 0。
		given := d["position"] != nil
		pos := int64(0)
		if given {
			pos = position(d)
		}
		save := func() any {
			if d["parent"] != nil {
				a.collection(tx, str(d["parent"]), "folder", true)
			}
			if !given && id != "" {
				pos = num(current["position"])
			}
			if id == "" && given || id != "" && (pos != num(current["position"]) || d["parent"] != current["parent"]) {
				// 同层显式插入时顺延冲突项，修改其版本以拦截旧客户端覆盖。
				next := pos
				for _, row := range query(tx, "select id,position from collection where source=? and parent is ? and position>=? and id<>? order by position,id", src, d["parent"], pos, id) {
					if num(row["position"]) > next {
						break
					}
					next++
					require(next <= maxPosition, 409)
					exec(tx, "update collection set position=?,revision=revision+1 where id=?", next, row["id"])
				}
			}
			if id == "" {
				if !given {
					pos = nextIn(tx,
						"select coalesce(max(position),-1)+1 n from collection where owner=? and source=? and parent is ?",
						a.owner, src, d["parent"])
				}
				id = key()
				exec(tx, "insert into collection(id,owner,source,local_id,kind,parent,title,position) values(?,?,?,?,?,?,?,?)", id, a.owner, src, id, kind, d["parent"], d["title"], pos)
			} else {
				exec(tx, "update collection set title=?,parent=?,position=?,revision=revision+1 where id=?", d["title"], d["parent"], pos, id)
				treeCheck(tx, src)
			}
			return a.collection(tx, id, kind, true)
		}
		if id == "" {
			return a.once(tx, "create-"+kind, d, save)
		}
		return save()
	})
}

// 逻辑容量按当前版本逐资产累计，不代表去重后能释放的磁盘空间。
func (a *request) photoUsage() any {
	return M{"items": query(a.db, `select a.source,a.kind,max(l.label) label,count(distinct a.id) assets,coalesce(sum(r.size),0) bytes
 from asset a left join resource r on r.asset=a.id and r.version=a.version
 left join login l on l.owner=a.owner and l.device=substr(a.source,1,instr(a.source,':')-1)
 where a.owner=? and a.trashed=0 and a.hidden=0 group by a.source,a.kind order by bytes desc,a.source,a.kind`, a.owner)}
}

func (s *service) registerPhotos(m *http.ServeMux) {
	s.routes(m, (*request).photoSelection, "GET photo-selection", "POST photo-selection", "GET photo-selection/export")
	s.routes(m, (*request).photoActions, "POST photo-actions")
	s.routes(m, (*request).photoUsage, "GET photo-usage")
	s.routes(m, (*request).timeline, "GET assets")
	s.routes(m, (*request).asset, "GET assets/{id}", "PATCH assets/{id}", "GET assets/{id}/preview")
	s.routes(m, (*request).resource, "GET asset-resources/{id}/content", "GET asset-resources/{id}/preview")
	s.routes(m, (*request).collections, "POST albums/{id}/copies", "GET albums/{id}", "DELETE albums/{id}/cover", "GET albums", "GET album-folders", "POST albums", "POST album-folders", "PATCH albums/{id}", "PATCH album-folders/{id}", "DELETE albums/{id}", "DELETE album-folders/{id}", "PUT albums/{id}/assets/{asset}", "DELETE albums/{id}/assets/{asset}")
}
