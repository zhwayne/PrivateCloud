package cloud

import (
	"crypto/rand"
	"database/sql"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"golang.org/x/crypto/argon2"
)

//go:embed schema.sql
var schema string

const currentSchema = "0011"

// 只允许已知可审计的旧版本作为快照来源，恢复和原根升级共用同一顺序。
var snapshotUpgrade = map[string]string{"0007": "0008", "0008": "0009", "0009": "0010", "0010": currentSchema}

func supportedSnapshot(version string) bool {
	return version == currentSchema || snapshotUpgrade[version] != ""
}

func key() string         { return hex.EncodeToString(random(16)) }
func random(n int) []byte { b := make([]byte, n); rand.Read(b); return b }

func Initialize(path, env string) (string, error) {
	parent, e := filepath.EvalSymlinks(filepath.Dir(path))
	if e != nil || !filepath.IsAbs(path) || filepath.Join(parent, filepath.Base(path)) != path || !validEnv(env) || inProject(path) {
		return "", errors.New("环境或路径无效")
	}
	id := uuid.NewString()
	sig := env + ":" + id
	// 初始化中断保留现场，仅在基线提交后写入根标记。
	for _, dir := range []string{"", "db", "objects", "cache", "staging"} {
		if e = os.Mkdir(filepath.Join(path, dir), 0700); e != nil {
			return "", e
		}
	}
	file := filepath.Join(path, "db/cloud.sqlite")
	f, e := os.OpenFile(file, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if e != nil {
		return "", e
	}
	if e = f.Close(); e != nil {
		return "", e
	}
	u := url.URL{Scheme: "file", Path: file, RawQuery: "mode=rw"}
	db, e := sql.Open("sqlite", u.String())
	if e != nil {
		return "", e
	}
	defer db.Close()
	tx, e := db.Begin()
	if e != nil {
		return "", e
	}
	defer tx.Rollback()
	if _, e = tx.Exec(schema + "\nINSERT INTO alembic_version VALUES ('" + currentSchema + "');"); e != nil {
		return "", e
	}
	if _, e = tx.Exec("insert into volume values(?)", sig); e != nil {
		return "", e
	}
	if e = tx.Commit(); e != nil {
		return "", e
	}
	return id, os.WriteFile(filepath.Join(path, ".privatecloud"), []byte(sig), 0600)
}

func passwordHash(password string) string {
	require(utf8.RuneCountInString(password) >= 12 && utf8.RuneCountInString(password) <= 256 && strings.TrimSpace(password) != "", 422)
	salt := random(16)
	encode := base64.RawStdEncoding.EncodeToString
	return "$argon2id$v=19$m=65536,t=3,p=4$" + encode(salt) + "$" + encode(argon2.IDKey([]byte(password), salt, 3, 65536, 4, 32))
}

func within(path, base string) bool {
	rel, e := filepath.Rel(base, path)
	return e == nil && filepath.IsLocal(rel)
}

func inProject(path string) bool {
	for p := path; p != filepath.Dir(p); p = filepath.Dir(p) {
		if _, e := os.Stat(filepath.Join(p, "server-go", "go.mod")); e == nil {
			return true
		}
	}
	return false
}

func validEnv(env string) bool { return env == "test" || env == "dev" || env == "lan" }

// 仅显式离线迁移可打开旧版本。沿用原标记锁，在同一事务补齐 DDL 与历史数据。
func Migrate(path, signature string) error {
	r, e := openRoot(path, signature, true)
	if e != nil {
		return e
	}
	defer r.Close()
	_, e = protect(func() any {
		// 为可审计的旧库保留升级前副本。
		version := str(one(r.db, "select version_num from alembic_version")["version_num"])
		if next := snapshotUpgrade[version]; next != "" {
			backup := filepath.Join(path, "db", "before-"+next+"-"+key()+".sqlite")
			r.snapshot(backup)
			old := openSnapshot(backup, true)
			defer old.Close()
			audit(old)
			require(one(old, "select signature from volume")["signature"] == signature, 409)
			syncDir(filepath.Dir(backup))
		}
		return write(r.db, func(tx database) any {
			version := str(one(tx, "select version_num from alembic_version")["version_num"])
			require(len(version) == 4 && ((strings.HasPrefix(version, "000") && version >= "0001" && version <= "0009") || supportedSnapshot(version)), 409)
			for _, step := range strings.Split(schema, "-- migration ")[1:] {
				next, ddl, _ := strings.Cut(step, "\n")
				if next > version {
					exec(tx, ddl)
					exec(tx, "update alembic_version set version_num=?", next)
				}
			}
			audit(tx)
			return nil
		})
	})
	return e
}
