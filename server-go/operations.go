package cloud

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"
	"time"

	"github.com/google/uuid"
	"modernc.org/sqlite"
)

type entry struct {
	Key    string `json:"key"`
	Size   int64  `json:"size"`
	Digest string `json:"digest"`
	Kind   string `json:"kind"`
}

type manifest struct {
	Format    int     `json:"format"`
	Schema    string  `json:"schema"`
	App       string  `json:"app"`
	Signature string  `json:"signature"`
	Time      string  `json:"time"`
	Database  string  `json:"database"`
	Files     []entry `json:"files"`
	Issues    int     `json:"issues"`
}

func audit(db database) {
	rows := query(db, "pragma integrity_check")
	require(len(rows) == 1 && rows[0]["integrity_check"] == "ok" && find(db, "pragma foreign_key_check") == nil, 409)
	versions := query(db, "select version_num from alembic_version")
	require(len(versions) == 1 && supportedSnapshot(str(versions[0]["version_num"])), 409)
	if versions[0]["version_num"] != "0007" {
		require(find(db, "select 1 from account a left join account_profile p on p.owner=a.id where p.owner is null") == nil, 409)
		require(find(db, "select 1 from account") == nil || find(db, "select 1 from account_profile where role='admin' and enabled=1") != nil, 409)
	}
	active := ""
	if versions[0]["version_num"] == "0009" || versions[0]["version_num"] == "0010" || versions[0]["version_num"] == "0011" {
		active = "a.trashed>=0 AND "
	}
	for _, q := range []string{
		"SELECT 1 FROM blob WHERE state!='ready'",
		"SELECT 1 FROM upload WHERE state IN ('publishing','corrupt')",
		"SELECT 1 FROM asset a WHERE " + active + "NOT EXISTS (SELECT 1 FROM resource r WHERE r.asset=a.id AND r.version=a.version)",
		"SELECT 1 FROM resource r JOIN blob b ON b.id=r.blob WHERE r.size<>b.size OR r.digest<>b.digest",
		"SELECT 1 FROM resource WHERE asset IS NOT NULL AND blob IS NULL",
		"SELECT 1 FROM node n JOIN upload u ON n.blob=u.id WHERE n.owner<>u.owner",
		"SELECT 1 FROM node n JOIN node p ON n.parent=p.id WHERE n.owner<>p.owner OR p.blob IS NOT NULL",
		"SELECT 1 FROM member m JOIN asset a ON a.id=m.asset JOIN collection c ON c.id=m.album WHERE c.owner<>a.owner OR c.kind!='album'",
		"SELECT 1 FROM resource r JOIN asset a ON a.id=r.asset JOIN upload u ON u.id=r.blob WHERE a.owner<>u.owner",
		"select 1 from blob b join upload u on b.id=u.id where u.state!='completed' or b.digest is not u.digest or b.size!=u.size",
	} {
		require(find(db, q+" limit 1") == nil, 409)
	}
}

func records(db database) []entry {
	audit(db)
	// 文件集合只从经过检查的数据库推导，绝不拼接清单提供的路径。
	rows := query(db, `select id,size,digest,'object' kind from blob
 union all select id,size,digest,'object' from upload where state='conflict'
 union all select id,offset,null,'stage' from upload where state='open' order by 1`)
	entries := []entry{}
	for _, r := range rows {
		id := str(r["id"])
		require(validKey.MatchString(id), 409)
		entries = append(entries, entry{id, num(r["size"]), str(r["digest"]), str(r["kind"])})
	}
	return entries
}

func checksum(path string) string {
	f := regular(path, os.O_RDONLY)
	defer f.Close()
	h := sha256.New()
	_, e := io.Copy(h, f)
	check(e)
	return fmt.Sprintf("%x", h.Sum(nil))
}

func save(path string, src io.Reader) {
	f := regular(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL)
	defer f.Close()
	_, e := io.Copy(f, src)
	check(e)
	check(f.Sync())
}

func copyFile(src, dst string) { f := regular(src, os.O_RDONLY); defer f.Close(); save(dst, f) }
func canonical(path string, existing bool) {
	require(filepath.IsAbs(path) && filepath.Clean(path) == path && !inProject(path), 409)
	if !existing {
		path = filepath.Dir(path)
	}
	real, e := filepath.EvalSymlinks(path)
	check(e)
	require(real == path, 409)
}

func openSnapshot(path string, ro bool) *sql.DB {
	u := url.URL{Scheme: "file", Path: path, RawQuery: "mode=rw&_pragma=foreign_keys(1)"}
	if ro {
		u.RawQuery = "mode=ro&immutable=1"
	}
	db, e := sql.Open("sqlite", u.String())
	check(e)
	return db
}

func verifyBackup(folder string, complete bool) manifest {
	canonical(folder, true)
	file := filepath.Join(folder, "manifest.json")
	if complete {
		f := regular(filepath.Join(folder, "COMPLETE"), os.O_RDONLY)
		defer f.Close()
		v, e := io.ReadAll(io.LimitReader(f, 65))
		check(e)
		require(string(v) == checksum(file), 409)
	}
	f := regular(file, os.O_RDONLY)
	defer f.Close()
	var m manifest
	d := json.NewDecoder(f)
	check(d.Decode(&m))
	require(d.Decode(new(any)) == io.EOF && supportedSnapshot(m.Schema) && m.Format == 1, 409)
	path := filepath.Join(folder, "snapshot.sqlite")
	require(checksum(path) == m.Database, 409)
	db := openSnapshot(path, true)
	defer db.Close()
	rows := query(db, "select signature from volume")
	require(len(rows) == 1 && rows[0]["signature"] == m.Signature, 409)
	require(one(db, "select version_num from alembic_version")["version_num"] == m.Schema, 409)
	entries := records(db)
	for i, item := range entries {
		path := filepath.Join(folder, item.Key)
		if item.Kind == "stage" {
			func() {
				f := regular(path, os.O_RDONLY)
				defer f.Close()
				var pos int64
				for _, c := range query(db, "select * from chunk where upload_id=? order by start", item.Key) {
					n := num(c["length"])
					require(pos == num(c["start"]) && n > 0 && n <= maxChunk && hashFile(f, n) == c["digest"], 409)
					pos += n
				}
				require(pos == item.Size, 409)
			}()
			entries[i].Digest = checksum(path)
		}
		verify(path, item.Size, entries[i].Digest)
	}
	require(reflect.DeepEqual(entries, m.Files), 409)
	return m
}

func (r *Root) snapshot(path string) {
	save(path, strings.NewReader(""))
	conn, e := r.db.Conn(context.Background())
	check(e)
	defer conn.Close()
	u := url.URL{Scheme: "file", Path: path}
	check(conn.Raw(func(src any) error {
		b, e := src.(interface {
			NewBackup(string) (*sqlite.Backup, error)
		}).NewBackup(u.String())
		if e != nil {
			return e
		}
		_, e = b.Step(-1)
		finish := b.Finish()
		if e != nil {
			return e
		}
		return finish
	}))
}

func (s *service) backup(folder string) manifest {
	canonical(folder, false)
	require(!within(folder, s.path), 409)
	issues := s.reconcile()
	for _, issue := range issues {
		require(strings.HasSuffix(issue, ":manual") || strings.HasSuffix(issue, ":unclaimed"), 409)
	}
	check(os.Mkdir(folder, 0700))
	path := filepath.Join(folder, "snapshot.sqlite")
	s.snapshot(path)
	db := openSnapshot(path, true)
	defer db.Close()
	m := manifest{1, currentSchema, "0.1.0", str(one(db, "select signature from volume")["signature"]), iso(time.Now().UTC(), "-07:00"), checksum(path), records(db), len(issues)}
	for i, item := range m.Files {
		kind := "objects"
		if item.Kind == "stage" {
			kind = "staging"
		}
		dest := filepath.Join(folder, item.Key)
		copyFile(s.file(kind, item.Key, false), dest)
		if item.Kind == "stage" {
			m.Files[i].Digest = checksum(dest)
		}
	}
	file := filepath.Join(folder, "manifest.json")
	save(file, strings.NewReader(encode(m)))
	syncDir(folder)
	// 回读所有字节并检查引用后才允许写成功标记。
	verifyBackup(folder, false)
	save(filepath.Join(folder, "COMPLETE"), strings.NewReader(checksum(file)))
	syncDir(folder)
	syncDir(filepath.Dir(folder))
	st, e := os.Stat(folder)
	check(e)
	root, e := s.marker.Stat()
	check(e)
	exec(s.db, "insert into backup_record values(?,?,?,?)", m.Time, len(m.Files), st.Sys().(*syscall.Stat_t).Dev == root.Sys().(*syscall.Stat_t).Dev, len(issues))
	return m
}

func restore(folder, path, env string) string {
	canonical(path, false)
	m := verifyBackup(folder, true)
	require(strings.HasPrefix(m.Signature, env+":") && !within(path, folder) && validEnv(env), 409)
	id := uuid.NewString()
	sig := env + ":" + id
	for _, dir := range []string{"", "db", "objects", "staging", "cache"} {
		check(os.Mkdir(filepath.Join(path, dir), 0700))
	}
	dst := filepath.Join(path, "db/cloud.sqlite")
	copyFile(filepath.Join(folder, "snapshot.sqlite"), dst)
	require(checksum(dst) == m.Database, 409)
	db := openSnapshot(dst, false)
	defer db.Close()
	// 快照不能复活已失效的凭证。保留设备来源映射，管理员可另行重连。
	write(db, func(tx database) any {
		if m.Schema != currentSchema {
			next := snapshotUpgrade[m.Schema]
			// 在独立副本升级，原始快照保持可由旧服务读取。
			_, ddl, ok := strings.Cut(schema, "-- migration "+next+"\n")
			require(ok, 409)
			// 快照升级一次补齐 next 之后的全部迁移，版本直接标为当前。
			exec(tx, ddl)
			exec(tx, "update alembic_version set version_num=?", currentSchema)
		}
		exec(tx, "update volume set signature=?", sig)
		exec(tx, "update login set revoked=unixepoch() where device is null and revoked is null")
		exec(tx, "update login set expires=0,refresh=null,refresh_until=0 where device is not null")
		exec(tx, "delete from backup_record")
		exec(tx, "update preview set state='pending',attempts=0")
		exec(tx, "update preview_variant set state='pending',attempts=0")
		return nil
	})
	audit(db)
	check(db.Close())
	for _, item := range m.Files {
		dir := filepath.Join(path, "staging")
		if item.Kind == "object" {
			dir = filepath.Join(path, "objects", item.Key[:2])
			if e := os.Mkdir(dir, 0700); !os.IsExist(e) {
				check(e)
			}
		}
		file := filepath.Join(dir, item.Key)
		copyFile(filepath.Join(folder, item.Key), file)
		verify(file, item.Size, item.Digest)
		syncDir(dir)
	}
	for _, dir := range []string{"db", "objects", "staging", "cache"} {
		syncDir(filepath.Join(path, dir))
	}
	// 标记最后写，未完成的恢复目录无法启动。
	save(filepath.Join(path, ".privatecloud"), strings.NewReader(sig))
	syncDir(path)
	syncDir(filepath.Dir(path))
	return id
}

func Maintenance(r *Root, args []string, env string) (string, error) {
	result, e := protect(func() any {
		var s *service
		if r != nil {
			s = &service{Root: r, path: filepath.Dir(r.marker.Name())}
		}
		switch args[0] {
		case "inspect":
			issues := s.reconcile()
			audit(r.db)
			for _, issue := range issues {
				k, c, _ := strings.Cut(issue, ":")
				fmt.Println(c, digest(k)[:12])
			}
			if len(issues) > 0 {
				panic("存在对账提示")
			}
			return ""
		case "restore":
			return restore(args[1], args[2], env)
		case "verify":
			m := verifyBackup(args[1], true)
			return fmt.Sprint(m.Time, " ", len(m.Files))
		case "backup":
			m := s.backup(args[1])
			return fmt.Sprint(m.Time, " ", len(m.Files), " 对账提示 ", m.Issues)
		case "relink":
			raw := base64.RawURLEncoding.EncodeToString(random(48))
			require(exec(s.db, "update login set expires=0,refresh=?,refresh_until=unixepoch()+300 where device=? and revoked is null", digest(raw), args[1]) == 1, 404)
			return raw
		}
		panic("未知维护命令")
	})
	return str(result), e
}
