package cloud

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

func decodeMap(raw string) M {
	var m M
	d := json.NewDecoder(strings.NewReader(raw))
	d.UseNumber()
	check(d.Decode(&m))
	return m
}

func covered(m M) bool {
	return m["access"] == "full" && m["enumerated"] == true && m["assets_enumerated"] == true && m["final_page"] == true && num(m["unread"]) == 0 && num(m["failures"]) == 0
}

func identifiers(m M, fields ...string) {
	for _, k := range fields {
		v := str(m[k])
		require(v != "" && len([]rune(v)) <= 512, 422)
	}
}

func group(m M, k string, limit int) []M {
	raw, ok := m[k].([]any)
	require(ok && len(raw) <= limit, 422)
	out := make([]M, len(raw))
	for i, x := range raw {
		v, ok := x.(M)
		require(ok, 422)
		out[i] = v
	}
	return out
}

func iso(t time.Time, zone string) string {
	fmt := "2006-01-02T15:04:05"
	if t.Nanosecond()/1000 != 0 {
		fmt += ".000000"
	}
	return t.Format(fmt + zone)
}

func validateManifest(m M) {
	defaults(m, M{"assets": []any{}, "collections": []any{}, "members": []any{}})
	require(len(m) == 12 && (m["access"] == "full" || m["access"] == "limited"), 422)
	identifiers(m, "batch_id", "epoch")
	for _, k := range []string{"assets_enumerated", "enumerated", "final_page"} {
		_, ok := m[k].(bool)
		require(ok, 422)
	}
	for _, k := range []string{"base_sequence", "unread", "failures"} {
		require(num(m[k]) >= 0, 422)
	}
	for k, limit := range map[string]int{"assets": 500, "collections": 500, "members": 5000} {
		seen := map[string]bool{}
		for _, r := range group(m, k, limit) {
			defaults(r, M{"removed": false})
			removed, ok := r["removed"].(bool)
			// 完整授权下，明确解绑可分批提交。来源资产和集合的移除仍要求完整扫描。
			unlink := k == "members" && m["access"] == "full" && num(m["unread"]) == 0 && num(m["failures"]) == 0
			require(ok && (!removed || covered(m) || unlink), 422)
			var id string
			switch k {
			case "assets":
				defaults(r, M{"taken": nil, "metadata": M{}})
				identifiers(r, "local_id")
				id = str(r["local_id"])
				_, ok := r["metadata"].(M)
				require(ok && len(r) == 7 && num(r["version"]) > 0 && num(r["version"]) <= 2147483647, 422)
				switch r["kind"] {
				case "photo", "video", "live", "raw":
				default:
					fail(422)
				}
				if r["taken"] != nil {
					t, e := time.Parse(time.RFC3339Nano, str(r["taken"]))
					require(e == nil, 422)
					r["taken"] = iso(t, "Z07:00")
				}
				keys, roles := map[string]bool{}, map[string]bool{}
				for _, res := range group(r, "resources", 64) {
					identifiers(res, "key", "role", "name", "media_type")
					key := str(res["key"])
					require(len(res) == 6 && !keys[key] && num(res["size"]) > 0 && validHash.MatchString(str(res["sha256"])), 422)
					keys[key] = true
					roles[str(res["role"])] = true
				}
				require(len(keys) == 0 || r["kind"] != "live" || roles["photo"] && roles["pairedVideo"], 422)
			case "collections":
				defaults(r, M{"parent": nil, "position": 0})
				identifiers(r, "local_id", "title")
				position(r)
				if r["parent"] != nil {
					identifiers(r, "parent")
				}
				require(len(r) == 6 && (r["kind"] == "folder" || r["kind"] == "album"), 422)
				id = encode([]any{r["kind"], r["local_id"]})
			case "members":
				defaults(r, M{"position": 0})
				identifiers(r, "album", "asset")
				position(r)
				require(len(r) == 4, 422)
				id = encode([]any{r["album"], r["asset"]})
			}
			require(!seen[id], 422)
			seen[id] = true
		}
	}
}

func planResources(tx database, batch, src string, item M) {
	old := find(tx, "select * from asset where source=? and local_id=?", src, item["local_id"])
	if old != nil && num(old["trashed"]) < 0 {
		return
	}
	var ver int64
	if old != nil {
		ver = num(old["version"])
	}
	next := num(item["version"])
	require(next == ver || next == ver+1, 409)
	list := group(item, "resources", 64)
	if len(list) == 0 {
		require(next == ver && old["kind"] == item["kind"], 422)
		return
	}
	previous := map[string]M{}
	for _, r := range query(tx, "select r.*,b.state from resource r join blob b on r.blob=b.id where asset=? and version=?", old["id"], ver) {
		previous[str(r["resource_key"])] = r
	}
	if next == ver {
		require(len(previous) == len(list) && item["kind"] == old["kind"], 409)
	}
	for i, r := range list {
		prior := previous[str(r["key"])]
		same := prior["state"] == "ready" && prior["digest"] == r["sha256"] && prior["size"] == num(r["size"])
		if ver == next {
			require(same && prior["role"] == r["role"] && prior["name"] == r["name"] && prior["media_type"] == r["media_type"] && prior["position"] == int64(i), 409)
			continue
		}
		var blob any
		if same {
			blob = prior["blob"]
		}
		exec(tx, "insert into resource(id,batch,local_id,version,resource_key,role,name,media_type,position,size,digest,blob) values(?,?,?,?,?,?,?,?,?,?,?,?)", key(), batch, item["local_id"], next, r["key"], r["role"], r["name"], r["media_type"], i, num(r["size"]), r["sha256"], blob)
	}
}

func (a *request) publishBatch(tx database, id, src string, m M) {
	for _, r := range group(m, "assets", 500) {
		old := find(tx, "select * from asset where source=? and local_id=?", src, r["local_id"])
		asset := key()
		meta := M{}
		if old != nil {
			// 永久删除后只保留来源标识，旧批次已暂存资源时拒绝发布。
			if num(old["trashed"]) < 0 {
				require(find(tx, "select 1 from resource where batch=? and local_id=?", id, r["local_id"]) == nil, 409)
				continue
			}
			asset = str(old["id"])
			meta = decodeMap(str(old["metadata"]))
		}
		for k, v := range r["metadata"].(M) {
			if v != nil {
				meta[k] = v
			}
		}
		var taken any
		if r["taken"] != nil {
			t, e := time.Parse(time.RFC3339Nano, str(r["taken"]))
			check(e)
			meta["original_time"] = iso(t, "-07:00")
			taken = iso(t.UTC(), "-07:00")
		}
		exec(tx, `insert into asset(id,owner,source,local_id,kind,version,metadata,taken,removed) values(?,?,?,?,?,?,?,?,?)
 on conflict(id) do update set kind=excluded.kind,version=excluded.version,metadata=excluded.metadata,taken=coalesce(excluded.taken,asset.taken),removed=excluded.removed,revision=asset.revision+1`, asset, a.owner, src, r["local_id"], r["kind"], num(r["version"]), encode(meta), taken, r["removed"])
		exec(tx, "update resource set asset=? where batch=? and local_id=?", asset, id, r["local_id"])
	}
	// 先分配全部来源映射，再连接父子关系，允许子项先于父项出现。
	cols := group(m, "collections", 500)
	for _, r := range cols {
		exec(tx, `insert into collection(id,owner,source,local_id,kind,title,position,removed) values(?,?,?,?,?,?,?,?)
 on conflict(source,kind,local_id) do update set title=excluded.title,position=excluded.position,removed=excluded.removed,revision=collection.revision+1`, key(), a.owner, src, r["local_id"], r["kind"], r["title"], position(r), r["removed"])
	}
	mapped := func(kind, local any) any {
		if local == nil {
			return nil
		}
		row := find(tx, "select id from collection where source=? and kind=? and local_id=?", src, kind, local)
		require(row != nil, 409)
		return row["id"]
	}
	for _, r := range cols {
		exec(tx, "update collection set parent=? where id=?", mapped("folder", r["parent"]), mapped(r["kind"], r["local_id"]))
	}
	treeCheck(tx, src)
	for _, r := range group(m, "members", 5000) {
		asset := find(tx, "select id,trashed from asset where source=? and local_id=?", src, r["asset"])
		require(asset != nil, 409)
		if num(asset["trashed"]) < 0 {
			continue
		}
		album := str(mapped("album", r["album"]))
		member(tx, album, str(asset["id"]), position(r), r["removed"] == true)
		exec(tx, "update collection set revision=revision+1 where id=?", album)
	}
}

func report(tx database, r M) M {
	m := decodeMap(str(r["manifest"]))
	return M{"id": r["id"], "batch_id": r["client_id"], "sequence": r["sequence"], "access": m["access"], "unread": m["unread"], "failures": m["failures"], "completed": r["completed"], "coverage_complete": r["sequence"] != nil && covered(m), "slots": query(tx, "select id,local_id,resource_key,upload from resource where batch=? and blob is null order by local_id,position", r["id"])}
}

func (a *request) batches() any {
	require(a.device != "", 403)
	id := a.PathValue("id")
	slot := a.PathValue("slot")
	return write(a.db, func(tx database) any {
		seq := func(epoch any) int64 {
			return num(one(tx, "select coalesce(max(sequence),0) seq from batch where owner=? and device=? and epoch=?", a.owner, a.device, epoch)["seq"])
		}
		if strings.HasSuffix(a.URL.Path, "/backup-state") {
			epoch := a.URL.Query().Get("epoch")
			require(epoch != "", 422)
			r := find(tx, "select * from batch where owner=? and device=? and epoch=? and sequence=?", a.owner, a.device, epoch, seq(epoch))
			if r == nil {
				return M{"sequence": 0, "coverage_complete": false}
			}
			state := report(tx, r)
			// 只返回本设备本序列的来源标识，增量扫描可以在导出资源前跳过云端删除项。
			state["excluded"] = query(tx, "select local_id from asset where owner=? and source=? and trashed<>0", a.owner, a.device+":"+epoch)
			return state
		}
		if id == "" {
			m := a.body
			validateManifest(m)
			manifest, e := legacyJSON(m)
			check(e)
			old := find(tx, "select * from batch where owner=? and device=? and epoch=? and client_id=?", a.owner, a.device, m["epoch"], m["batch_id"])
			if old != nil {
				require(old["manifest"] == manifest, 409)
				return report(tx, old)
			}
			require(num(m["base_sequence"]) == seq(m["epoch"]), 409)
			id = key()
			exec(tx, "insert into batch(id,owner,device,epoch,client_id,manifest) values(?,?,?,?,?,?)", id, a.owner, a.device, m["epoch"], m["batch_id"], manifest)
			for _, r := range group(m, "assets", 500) {
				planResources(tx, id, a.device+":"+str(m["epoch"]), r)
			}
		}
		get := func() M {
			return one(tx, "select * from batch where id=? and owner=? and device=?", id, a.owner, a.device)
		}
		b := get()
		if slot != "" {
			upload := a.once(tx, "slot", []any{id, slot}, func() any {
				r := find(tx, "select r.*,u.state,u.expires from resource r left join upload u on u.id=r.upload where r.id=? and r.batch=? and r.blob is null", slot, id)
				require(r != nil && b["sequence"] == nil, 409)
				if r["state"] == "publishing" || r["state"] == "open" && num(r["expires"]) > time.Now().Unix() {
					return r["upload"]
				}
				k := a.newUpload(tx, a.owner, M{"parent_id": id, "device": a.device, "name": r["name"], "slot": slot}, num(r["size"]), r["digest"])
				exec(tx, "update resource set upload=? where id=?", k, slot)
				return k
			})
			return publicUpload(one(tx, "select * from upload where id=? and owner=?", upload, a.owner))
		}
		if strings.HasSuffix(a.URL.Path, "/complete") && b["sequence"] == nil {
			m := decodeMap(str(b["manifest"]))
			n := seq(b["epoch"])
			require(n == num(m["base_sequence"]), 409)
			require(find(tx, "select 1 from resource r left join blob b on b.id=r.blob where r.batch=? and (b.id is null or b.state!='ready') limit 1", id) == nil, 409)
			a.publishBatch(tx, id, a.device+":"+str(b["epoch"]), m)
			exec(tx, "update batch set sequence=?,completed=unixepoch() where id=?", n+1, id)
		}
		return report(tx, get())
	})
}

func (s *service) registerBatch(m *http.ServeMux) {
	s.routes(m, (*request).batches, "POST backup-batches", "GET backup-state", "GET backup-batches/{id}", "POST backup-batches/{id}/slots/{slot}", "POST backup-batches/{id}/complete")
}
