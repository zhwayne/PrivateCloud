package cloud

import (
	"modernc.org/sqlite"
	"net/url"
	"testing"
)

// 只在隔离目录验证驱动备份接口。完整离线备份还需要原件与清单。
func checkSnapshot(t *testing.T, r *Root, path string) {
	t.Helper()
	conn, err := r.db.Conn(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	dst := url.URL{Scheme: "file", Path: path}
	err = conn.Raw(func(src any) error {
		b, e := src.(interface {
			NewBackup(string) (*sqlite.Backup, error)
		}).NewBackup(dst.String())
		if e != nil {
			return e
		}
		_, e = b.Step(-1)
		finish := b.Finish()
		if e != nil {
			return e
		}
		return finish
	})
	if err != nil {
		t.Fatal(err)
	}
}
