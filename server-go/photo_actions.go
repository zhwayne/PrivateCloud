package cloud

import "time"

// 批量请求在写事务内逐项核对版本。移动同时锁定两个相册，任一项过期则整个事务回滚。
func (a *request) photoActions() any {
	d := a.body
	var garbage []string
	result := write(a.db, func(tx database) any {
		return a.once(tx, "photo-actions", d, func() any {
			action := str(d["action"])
			items := group(d, "items", 500)
			require(len(items) > 0, 422)
			album, target := str(d["album"]), str(d["target"])
			var adjusted any
			if action == "set_taken" {
				value, err := time.Parse(time.RFC3339Nano, str(d["taken"]))
				require(err == nil && value.UTC().Year() > 0 && value.UTC().Year() <= 9999, 422)
				adjusted = iso(value.UTC(), "-07:00")
			}
			switch action {
			case "create_album":
				// 与成员写入同一事务，任何版本冲突都不能留下空相册。
				album = a.newRootAlbum(tx, str(d["title"]))
				target = album
				action = "add"
			case "add", "remove", "move", "order", "cover":
				require(a.collection(tx, album, "album", true)["revision"] == num(d["revision"]), 412)
				if action == "move" {
					require(target != album, 422)
					require(a.collection(tx, target, "album", true)["revision"] == num(d["target_revision"]), 412)
				} else {
					target = album
				}
			case "trash", "restore", "purge", "favorite", "unfavorite", "archive", "unarchive", "hide", "unhide", "set_taken", "reset_taken":
				album = ""
			default:
				fail(422)
			}
			seen := map[string]bool{}
			for _, item := range items {
				id := str(item["id"])
				require(id != "" && !seen[id], 422)
				seen[id] = true
				row := one(tx, "select revision,trashed from asset where owner=? and id=? and trashed>=0", a.owner, id)
				require(row["revision"] == num(item["revision"]), 412)
				require((num(row["trashed"]) > 0) == (action == "restore" || action == "purge"), 409)
				if album != "" && action != "add" {
					one(tx, "select 1 from member where album=? and asset=?", album, id)
				}
				switch action {
				case "add", "move":
					if find(tx, "select 1 from member where album=? and asset=?", target, id) == nil {
						member(tx, target, id, nextIn(tx, "select coalesce(max(position),-1)+1 n from member where album=?", target), false)
					}
					if action == "move" {
						member(tx, album, id, 0, true)
					}
				case "remove":
					member(tx, album, id, 0, true)
				case "cover":
					require(len(items) == 1, 422)
					exec(tx, "insert into album_cover values(?,?) on conflict(album) do update set asset=excluded.asset", album, id)
				case "set_taken", "reset_taken":
					// 来源更新仍写 taken，取消调整时重新显示最新来源值。
					exec(tx, "update asset set adjusted_taken=?,revision=revision+1 where id=?", adjusted, id)
				case "archive", "unarchive":
					exec(tx, "update asset set archived=?,revision=revision+1 where id=?", action == "archive", id)
				case "hide", "unhide":
					exec(tx, "update collection set revision=revision+1 where id in (select album from member where asset=?)", id)
					exec(tx, "update asset set hidden=?,revision=revision+1 where id=?", action == "hide", id)
				case "favorite", "unfavorite":
					exec(tx, "update asset set favorite=?,revision=revision+1 where id=?", action == "favorite", id)
				case "trash", "restore":
					// 软删除隐藏成员，保留顺序。已删除的相册由外键级联清理。
					exec(tx, "update collection set revision=revision+1 where id in (select album from member where asset=?)", id)
					exec(tx, "update asset set trashed=case when ? then unixepoch() else 0 end,revision=revision+1 where id=?", action == "trash", id)
				case "purge":
					garbage = append(garbage, purgeMedia(tx, id)...)
				}
			}
			if action == "order" {
				pos := position(d)
				makeRoom(tx, album, pos, int64(len(items)), seen)
				for i, item := range items {
					member(tx, album, str(item["id"]), pos+int64(i), false)
				}
			}
			if album != "" {
				exec(tx, "update collection set revision=revision+1 where id in (?,?)", album, target)
			}
			if d["action"] == "create_album" {
				return M{"count": len(items), "album": album}
			}
			return M{"count": len(items)}
		})
	})
	// 提交后才能清理文件，崩溃时由启动恢复继续。
	for _, id := range garbage {
		a.finishDelete(id)
	}
	return result
}

func markUnused(tx database, k string) bool {
	return exec(tx, "update blob set state='deleting' where id=? and state='ready' and not exists(select 1 from node where blob=?) and not exists(select 1 from resource where blob=?)", k, k, k) > 0
}

func (a *request) albumList(kind, id string) any {
	q := `select c.*,
 (select count(*) from member m join asset a on a.id=m.asset where m.album=c.id and a.trashed=0 and a.hidden=0) asset_count,
 (select count(*) from member m join asset a on a.id=m.asset where m.album=c.id and a.trashed=0 and a.hidden=0 and a.kind='video') video_count,
 (select m.asset from member m join asset a on a.id=m.asset left join album_cover p on p.album=m.album and p.asset=m.asset
 where m.album=c.id and a.trashed=0 and a.hidden=0 and exists(
 select 1 from resource r join blob b on b.id=r.blob join preview v on v.blob=b.id
 where r.asset=a.id and r.version=a.version and b.state='ready' and v.state!='failed')
 order by p.asset is null,m.position,m.asset desc limit 1) cover
 from collection c where c.owner=? and c.kind=?`
	if id != "" {
		row := one(a.db, q+" and c.id=?", a.owner, kind, id)
		// 详情附带当前版本原件总字节数，列表不重复计算以免每次刷新扫描全部成员。
		row["byte_count"] = num(one(a.db, `select coalesce(sum(r.size),0) n from member m
 join asset a on a.id=m.asset join resource r on r.asset=a.id and r.version=a.version
 where m.album=? and a.trashed=0 and a.hidden=0`, id)["n"])
		return row
	}
	return M{"items": query(a.db, q+" and instr(lower(title),lower(?))>0 order by position,id", a.owner, kind, a.URL.Query().Get("q"))}
}

// 为连续的一组位置腾出空间，保留未选择成员的相对顺序和指定封面。
func makeRoom(tx database, album string, pos, count int64, moving map[string]bool) {
	next := pos + count
	require(next-1 <= maxPosition, 422)
	for _, r := range query(tx, "select asset,position from member where album=? and position>=? order by position,asset desc", album, pos) {
		if num(r["position"]) >= next {
			break
		}
		id := str(r["asset"])
		if moving[id] {
			continue
		}
		require(next <= maxPosition, 409)
		member(tx, album, id, next, false)
		next++
	}
}

func purgeMedia(tx database, id string) (garbage []string) {
	// 已经分配槽位的增量仍可能持有同一原件，待该批次发布后再允许清除。
	require(find(tx, `select 1 from resource r join batch b on b.id=r.batch join asset a
 on a.source=b.device||':'||b.epoch and a.local_id=r.local_id
 where a.id=? and b.sequence is null and r.asset is null limit 1`, id) == nil, 409)
	// 清除成员会同时让相册封面级联失效，所有受影响相册必须推进版本，
	// 否则其他客户端仍以旧版本展示数量和封面并可能继续写入。
	for _, r := range query(tx, "select distinct album from member where asset=?", id) {
		exec(tx, "update collection set revision=revision+1 where id=?", r["album"])
	}
	blobs := query(tx, "select distinct blob from resource where asset=?", id)
	exec(tx, "delete from member where asset=?", id)
	exec(tx, "delete from resource where asset=?", id)
	exec(tx, "update asset set trashed=-1,hidden=0,archived=0,metadata='{}',taken=null,adjusted_taken=null,caption='',favorite=0,revision=revision+1 where id=?", id)
	for _, r := range blobs {
		k := str(r["blob"])
		if markUnused(tx, k) {
			garbage = append(garbage, k)
		}
	}
	return garbage
}
