package cloud

import (
	"encoding/json"
	"net/http"
	"strings"
)

func assetInfo(r M) M {
	var meta M
	check(json.Unmarshal([]byte(str(r["metadata"])), &meta))
	r["metadata"] = meta
	return r
}

func (a *request) collection(tx database, id, kind string, edit bool) M {
	r := one(tx, "select * from collection where owner=? and id=? and kind=?", a.owner, id, kind)
	require(!edit || r["source"] == "cloud:"+a.owner, 403)
	return r
}

func (a *request) timeline() any {
	q := a.URL.Query()
	album := q.Get("album")
	limit := pageLimit(a)
	sql := " from asset a "
	order := "coalesce(a.taken,'')"
	args := []any{}
	if album != "" {
		a.collection(a.db, album, "album", false)
		sql += "join member m on m.asset=a.id and m.album=? "
		args = append(args, album)
		order = "-m.position"
	}
	sql += "where a.owner=?"
	args = append(args, a.owner)
	if c := q.Get("cursor"); c != "" {
		last := find(a.db, "select "+order+" v"+sql+" and a.id=?", append(args, c)...)
		require(last != nil, 409)
		sql += " and (" + order + ",a.id)<(?,?)"
		args = append(args, last["v"], c)
	}
	rows := query(a.db, "select a.*"+sql+" order by "+order+" desc,a.id desc limit ?", append(args, limit+1)...)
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
	const get = "select * from asset where owner=? and id=?"
	if a.Method == "PATCH" {
		v, ok := a.body["favorite"].(bool)
		require(ok && len(a.body) == 1, 422)
		return write(a.db, func(tx database) any {
			require(one(tx, get, a.owner, id)["revision"] == a.version(), 412)
			exec(tx, "update asset set favorite=?,revision=revision+1 where id=?", v, id)
			return assetInfo(one(tx, get, a.owner, id))
		})
	}
	row := assetInfo(one(a.db, get, a.owner, id))
	if strings.HasSuffix(a.URL.Path, "/preview") {
		r := one(a.db, "select r.blob from resource r join blob b on b.id=r.blob where r.asset=? and r.version=? and b.state='ready' order by case when role='photo' then 0 when media_type like 'image/%' then 1 else 2 end,position limit 1", id, row["version"])
		return a.preview(str(r["blob"]), false)
	}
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
	n := one(a.db, "select r.* from resource r join asset a on a.id=r.asset where r.id=? and a.owner=?", a.PathValue("id"), a.owner)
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

func (a *request) collections() any {
	kind := "album"
	if strings.HasPrefix(a.URL.Path, "/api/v1/album-folders") {
		kind = "folder"
	}
	id, asset := a.PathValue("id"), a.PathValue("asset")
	src := "cloud:" + a.owner
	if a.Method == "GET" {
		return M{"items": query(a.db, "select * from collection where owner=? and kind=? order by position,id", a.owner, kind)}
	}
	return write(a.db, func(tx database) any {
		if id != "" {
			require(a.collection(tx, id, kind, true)["revision"] == a.version(), 412)
		}
		if asset != "" {
			one(tx, "select id from asset where owner=? and id=?", a.owner, asset)
			var pos int64
			if a.Method == "PUT" {
				if a.body["position"] != nil {
					pos = position(a.body)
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
		defaults(d, M{"parent": nil})
		require(
			(len(d) == 2 || len(d) == 3) && str(d["title"]) != "" &&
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
			if id == "" {
				if !given {
					pos = nextIn(tx,
						"select coalesce(max(position),-1)+1 n from collection where owner=? and source=? and parent is ?",
						a.owner, src, d["parent"])
				}
				id = key()
				exec(tx, "insert into collection(id,owner,source,local_id,kind,parent,title,position) values(?,?,?,?,?,?,?,?)", id, a.owner, src, id, kind, d["parent"], d["title"], pos)
			} else {
				if !given {
					pos = num(a.collection(tx, id, kind, true)["position"])
				}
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

func (s *service) registerPhotos(m *http.ServeMux) {
	s.routes(m, (*request).timeline, "GET assets")
	s.routes(m, (*request).asset, "GET assets/{id}", "PATCH assets/{id}", "GET assets/{id}/preview")
	s.routes(m, (*request).resource, "GET asset-resources/{id}/content", "GET asset-resources/{id}/preview")
	s.routes(m, (*request).collections, "GET albums", "GET album-folders", "POST albums", "POST album-folders", "PATCH albums/{id}", "PATCH album-folders/{id}", "DELETE albums/{id}", "DELETE album-folders/{id}", "PUT albums/{id}/assets/{asset}", "DELETE albums/{id}/assets/{asset}")
}
