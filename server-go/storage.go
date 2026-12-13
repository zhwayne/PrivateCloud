package cloud

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
)

var validKey = regexp.MustCompile("^[0-9a-f]{32}$")
var validHash = regexp.MustCompile("^[0-9a-f]{64}$")

func (s *service) lock(id string) func() {
	require(validKey.MatchString(id), 404)
	l := &s.locks[sha256.Sum256([]byte(id))[0]%128]
	l.Lock()
	return l.Unlock
}

func syncDir(dir string) { f, e := os.Open(dir); check(e); defer f.Close(); check(f.Sync()) }
func (s *service) dir(name string) string {
	path := filepath.Join(s.path, name)
	info, e := os.Lstat(path)
	check(e)
	root, e := s.marker.Stat()
	check(e)
	require(info.IsDir() && info.Sys().(*syscall.Stat_t).Dev == root.Sys().(*syscall.Stat_t).Dev, 409)
	return path
}

func (s *service) file(kind, id string, create bool) string {
	require(validKey.MatchString(id), 404)
	dir := s.dir(kind)
	if kind == "objects" {
		if create {
			e := os.Mkdir(filepath.Join(dir, id[:2]), 0700)
			if !os.IsExist(e) {
				check(e)
			}
			syncDir(dir)
		}
		dir = s.dir(filepath.Join(kind, id[:2]))
	}
	return filepath.Join(dir, id)
}

func regular(path string, flags int) *os.File {
	f, e := os.OpenFile(path, syscall.O_NOFOLLOW|syscall.O_NONBLOCK|flags, 0600)
	check(e)
	st, e := f.Stat()
	if e != nil || !st.Mode().IsRegular() {
		f.Close()
		check(e)
		fail(409)
	}
	return f
}

func hashFile(f io.Reader, n int64) string {
	h := sha256.New()
	size, e := io.Copy(h, io.LimitReader(f, n))
	check(e)
	require(size == n, 409)
	return fmt.Sprintf("%x", h.Sum(nil))
}

func verify(path string, size int64, sum string) {
	f := regular(path, os.O_RDONLY)
	defer f.Close()
	st, e := f.Stat()
	check(e)
	if st.Size() != size || hashFile(f, size) != sum {
		panic(failure{422, "checksum", M{}})
	}
}

func (s *service) newUpload(tx database, owner string, target M, size int64, sum any) string {
	require(size >= 0 && (sum == nil || validHash.MatchString(str(sum))), 422)
	free, _ := s.disk()
	require(size <= free-64*1024*1024, 507)
	id := key()
	path := s.file("staging", id, false)
	f := regular(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY)
	defer f.Close()
	check(f.Sync())
	syncDir(filepath.Dir(path))
	exec(tx, "insert into upload(id,owner,target,size,digest,expires) values(?,?,?,?,?,unixepoch()+86400)", id, owner, encode(target), size, sum)
	return id
}

func target(row M) M { var t M; check(json.Unmarshal([]byte(str(row["target"])), &t)); return t }
func publicUpload(row M) M {
	t := target(row)
	result := M{"id": row["id"], "size": row["size"], "offset": row["offset"], "max_chunk_size": maxChunk, "expires_at": stamp(row["expires"]), "state": row["state"], "sha256": row["digest"], "node_id": row["result"], "parent_id": t["parent_id"], "name": t["name"]}
	if t["kind"] != nil {
		result["kind"] = t["kind"]
		result["asset_id"] = row["result"]
		delete(result, "node_id")
	}
	return result
}

func (s *service) appendChunk(row M, offset int64, data []byte, sum string) int64 {
	id := str(row["id"])
	n := int64(len(data))
	if row["state"] != "open" || offset != num(row["offset"]) {
		panic(failure{409, "offset_conflict", M{"offset": row["offset"]}})
	}
	require(n > 0 && n <= num(row["size"])-offset, 413)
	if fmt.Sprintf("%x", sha256.Sum256(data)) != sum {
		panic(failure{422, "checksum", M{}})
	}
	free, _ := s.disk()
	require(n <= free-64*1024*1024, 507)
	f := regular(s.file("staging", id, false), os.O_RDWR)
	defer f.Close()
	st, e := f.Stat()
	check(e)
	require(st.Size() >= offset && st.Sys().(*syscall.Stat_t).Nlink == 1, 409)
	// 只截断数据库尚未确认的尾部。块同步成功后才推进偏移。
	check(f.Truncate(offset))
	_, e = f.WriteAt(data, offset)
	check(e)
	check(f.Sync())
	s.reached("write")
	write(s.db, func(tx database) any {
		exec(tx, "insert into chunk values(?,?,?,?)", id, offset, n, sum)
		require(exec(tx, "update upload set offset=? where id=? and offset=? and state='open'", offset+n, id, offset) == 1, 409)
		return nil
	})
	return offset + n
}

func (s *service) bind(row, t M, sum string) (result string) {
	id, owner := str(row["id"]), str(row["owner"])
	defer func() {
		if x := recover(); x != nil {
			if f, ok := x.(failure); ok && (f.status == 409 || f.status == 404) {
				exec(s.db, "update upload set state='conflict' where id=? and state='publishing'", id)
				fail(409)
			}
			panic(x)
		}
	}()
	// Blob、业务引用和完成结果必须同事务提交。绑定冲突保留原件。
	return write(s.db, func(tx database) any {
		exec(tx, "insert into blob values(?,?,?,'ready')", id, row["size"], sum)
		if t["slot"] != nil {
			require(exec(tx, "update resource set blob=? where id=? and upload=? and digest=? and size=? and blob is null", id, t["slot"], id, sum, row["size"]) == 1, 409)
			result = str(t["slot"])
		} else if t["kind"] != nil {
			result = createMedia(tx, owner, str(t["kind"]), t["name"], row["size"], sum, id)
		} else {
			parent := str(t["parent_id"])
			visible(tx, owner, parent, "", true)
			result = insertNode(tx, owner, parent, str(t["name"]), id)
		}
		require(exec(tx, "update upload set state='completed',result=? where id=? and state='publishing'", result, id) == 1, 409)
		return result
	}).(string)
}

func (s *service) publish(row M, sum string) M {
	id := str(row["id"])
	t := target(row)
	size := num(row["size"])
	if sum == "" {
		sum = str(row["digest"])
	}
	if row["digest"] != nil && sum != row["digest"] {
		panic(failure{422, "checksum", M{}})
	}
	result := str(row["result"])
	if row["state"] != "completed" {
		require(row["state"] == "open" || row["state"] == "publishing", 409)
		if sum == "" || row["offset"] != row["size"] {
			panic(failure{422, "incomplete", M{}})
		}
		stage, dest := s.file("staging", id, false), s.file("objects", id, true)
		if row["state"] == "open" {
			verify(stage, size, sum)
			exec(s.db, "update upload set state='publishing',digest=? where id=?", sum, id)
			s.reached("intent")
		}
		// 发布意图先落库。崩溃导致双名时仅允许同一 inode。
		st, e := os.Lstat(dest)
		if os.IsNotExist(e) {
			if row["state"] != "open" {
				verify(stage, size, sum)
			}
			check(os.Link(stage, dest))
			s.reached("linked")
		} else {
			check(e)
			verify(dest, size, sum)
			temp, e := os.Lstat(stage)
			if !os.IsNotExist(e) {
				check(e)
				require(os.SameFile(st, temp), 409)
			}
		}
		syncDir(filepath.Dir(dest))
		removeFile(stage)
		syncDir(filepath.Dir(stage))
		s.reached("published")
		result = s.bind(row, t, sum)
		s.reached("committed")
	}
	field := "node_id"
	if t["slot"] != nil {
		field = "resource_id"
	} else if t["kind"] != nil {
		field = "asset_id"
	}
	return M{field: result, "size": size, "sha256": sum}
}

func removeFile(path string) {
	if e := os.Remove(path); !os.IsNotExist(e) {
		check(e)
	}
}

func (s *service) finishDelete(id string) {
	s.reached("deleting")
	defer s.lock(id)()
	require(find(s.db, "select 1 from blob where id=? and state='deleting' and not exists(select 1 from node where blob=?) and not exists(select 1 from resource where blob=?)", id, id, id) != nil, 409)
	path := s.file("objects", id, false)
	removeFile(s.file("cache", id, false))
	for size := range previewSizes {
		removeFile(s.variantFile(id, size))
	}
	removeFile(path)
	syncDir(filepath.Dir(path))
	s.reached("unlinked")
	exec(s.db, "delete from blob where id=? and state='deleting'", id)
}

func (s *service) prefix(row M) {
	id := str(row["id"])
	f := regular(s.file("staging", id, false), os.O_RDWR)
	defer f.Close()
	st, e := f.Stat()
	check(e)
	require(st.Sys().(*syscall.Stat_t).Nlink == 1, 409)
	var pos int64
	for _, c := range query(s.db, "select * from chunk where upload_id=? order by start", id) {
		n := num(c["length"])
		require(pos == num(c["start"]) && hashFile(f, n) == c["digest"], 409)
		pos += n
	}
	require(pos == num(row["offset"]), 409)
	if st.Size() > pos {
		check(f.Truncate(pos))
		check(f.Sync())
	}
}

func (s *service) reconcile() []string {
	issues := []string{}
	expected := map[string]bool{}
	for _, row := range query(s.db, "select u.*,b.state physical from upload u left join blob b on b.id=u.id") {
		id := str(row["id"])
		state := str(row["state"])
		if row["physical"] == "deleting" {
			s.finishDelete(id)
			continue
		}
		if (state == "open" || state == "conflict") && num(row["expires"]) <= time.Now().Unix() {
			exec(s.db, "update upload set state='expired' where id=?", id)
			continue
		}
		func() {
			defer func() {
				if x := recover(); x != nil {
					e, _ := x.(error)
					f, ok := x.(failure)
					if !errors.Is(e, os.ErrNotExist) && !(ok && (f.status == 409 || f.status == 422)) {
						panic(x)
					}
					if row["physical"] != nil {
						exec(s.db, "update blob set state='missing' where id=?", id)
					} else {
						exec(s.db, "update upload set state='corrupt' where id=? and state!='conflict'", id)
					}
					issues = append(issues, id+":damaged")
				}
			}()
			switch {
			case row["physical"] != nil || state == "conflict":
				expected["objects/"+id] = true
				verify(s.file("objects", id, false), num(row["size"]), str(row["digest"]))
				if row["physical"] != "ready" {
					issues = append(issues, id+":manual")
				}
			case state == "open":
				expected["staging/"+id] = true
				s.prefix(row)
			case state == "publishing":
				expected["objects/"+id] = true
				s.publish(row, "")
			case state == "corrupt":
				issues = append(issues, id+":corrupt")
			}
		}()
	}
	for _, kind := range []string{"objects", "staging"} {
		base := s.dir(kind)
		check(filepath.WalkDir(base, func(path string, d os.DirEntry, e error) error {
			if e != nil {
				return e
			}
			if path == base {
				return nil
			}
			rel := strings.TrimPrefix(path, base+"/")
			if d.IsDir() && kind == "objects" && len(rel) == 2 {
				return nil
			}
			id := d.Name()
			if d.IsDir() || !expected[kind+"/"+id] || kind == "objects" && rel != id[:2]+"/"+id {
				issues = append(issues, id+":unclaimed")
			}
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}))
	}
	s.issues = len(issues)
	return issues
}

// 仅供隔离的子进程测试观察持久化边界，运行服务不注入回调。
func (s *service) reached(point string) {
	if s.checkpoint != nil {
		s.checkpoint(point)
	}
}
