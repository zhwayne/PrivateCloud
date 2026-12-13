package cloud

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"github.com/google/uuid"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"

	"modernc.org/sqlite"
)

// 锁覆盖连接池的整个生命周期，确保停服交接前所有数据库操作已结束。
type Root struct {
	jobs   sync.WaitGroup
	db     *sql.DB
	marker *os.File
}

func (r *Root) Close() error { r.jobs.Wait(); return errors.Join(r.db.Close(), r.marker.Close()) }

func OpenRoot(path, signature string) (*Root, error) {
	return openRoot(path, signature, false)
}

func openRoot(path, signature string, migrating bool) (*Root, error) {
	env, id, found := strings.Cut(signature, ":")
	if !found || !validEnv(env) || uuid.Validate(id) != nil {
		return nil, errors.New("无效环境或根身份")
	}
	real, err := filepath.EvalSymlinks(path)
	if err != nil || real != path || !filepath.IsAbs(path) || inProject(path) {
		return nil, errors.New("根路径错误")
	}
	var dev uint64
	for _, name := range []string{"", "db", "staging", "objects", "cache", ".privatecloud", "db/cloud.sqlite"} {
		info, err := os.Lstat(filepath.Join(path, name))
		if err != nil {
			return nil, err
		}
		st := info.Sys().(*syscall.Stat_t)
		if name == "" {
			dev = uint64(st.Dev)
		}
		mode := os.ModeDir | 0700
		if name == ".privatecloud" || name == "db/cloud.sqlite" {
			if st.Nlink != 1 {
				return nil, errors.New("文件链接数错误")
			}
			mode = 0600
		}
		if uint64(st.Dev) != dev || int(st.Uid) != os.Getuid() || info.Mode() != mode {
			return nil, errors.New("根布局错误")
		}
	}
	f, err := os.Open(filepath.Join(path, ".privatecloud"))
	if err != nil {
		return nil, err
	}
	ok := false
	defer func() {
		if !ok {
			f.Close()
		}
	}()
	if err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return nil, err
	}
	data, err := io.ReadAll(io.LimitReader(f, 65))
	if err != nil || len(data) > 64 || signature == "" || string(data) != signature {
		return nil, errors.New("根身份不匹配")
	}
	// mode=rw 禁止掉盘时创建空库。连接参数对池内每条连接生效。
	u := url.URL{Scheme: "file", Path: filepath.Join(path, "db/cloud.sqlite"), RawQuery: "mode=rw&_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_txlock=immediate"}
	base, err := sqlite.NewConnector(u.String())
	if err != nil {
		return nil, err
	}
	db := sql.OpenDB(rootConnector{base, signature, migrating})
	if err = db.Ping(); err != nil {
		db.Close()
		return nil, err
	}
	ok = true
	return &Root{db: db, marker: f}, nil
}

type rootConnector struct {
	driver.Connector
	signature string
	migrating bool
}

// 连接池扩容或重连时再次核对库身份，避免新连接落到被替换的文件。
func (c rootConnector) Connect(ctx context.Context) (driver.Conn, error) {
	conn, err := c.Connector.Connect(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := conn.(driver.QueryerContext).QueryContext(ctx, `
 SELECT signature,version_num FROM volume CROSS JOIN alembic_version
 WHERE (SELECT count(*) FROM volume)=1 AND (SELECT count(*) FROM alembic_version)=1`, nil)
	if err != nil {
		conn.Close()
		return nil, err
	}
	values := make([]driver.Value, 2)
	err = rows.Next(values)
	closeErr := rows.Close()
	if err != nil || closeErr != nil || values[0] != c.signature || (!c.migrating && values[1] != currentSchema) {
		conn.Close()
		return nil, errors.Join(errors.New("数据库身份或版本错误"), err, closeErr)
	}
	return conn, nil
}
