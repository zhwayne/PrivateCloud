package cloud

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
)

func TestPythonRoot(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "云 ?#")
	const id = "e77f4973-8790-4ec4-bac0-2044a29eaabb"
	const sig = "test:" + id
	python := func(src string) {
		cmd := exec.Command(".venv/bin/python", "-c", "from cloud.database import Settings,initialize,locked_engine\ncfg=Settings.load()\n"+src)
		cmd.Dir = "../server"
		cmd.Env = []string{"PC_ENV=test", "PC_ROOT=" + path, "PC_IDENTITY=" + id, "PATH=" + os.Getenv("PATH")}
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%s %v", out, err)
		}
	}
	python("initialize(cfg)\nfrom alembic import command,config\ncommand.upgrade(config.Config('alembic.ini'),'head')")
	reject := func(signature string) {
		t.Helper()
		if r, e := OpenRoot(path, signature); e == nil {
			r.Close()
			t.Fatal("错误接受根")
		}
	}
	python(`from cloud.auth import create_account
with locked_engine(cfg) as engine:
    create_account(engine, "隔离测试_password_123")`)
	reject("test:wrong")
	r, e := OpenRoot(path, sig)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() {
		if r != nil {
			r.Close()
		}
	})
	var hash string
	if e = r.db.QueryRow("SELECT password FROM account").Scan(&hash); e != nil {
		t.Fatal(e)
	}
	if !matchesPassword(hash, "隔离测试_password_123") || matchesPassword(hash, "wrong") || matchesPassword("bad", "wrong") {
		t.Fatal("密码兼容错误")
	}
	checkSnapshot(t, r, filepath.Join(dir, "snapshot.sqlite"))
	if _, e = OpenRoot(path, sig); !errors.Is(e, syscall.EWOULDBLOCK) {
		t.Fatal(e)
	}
	python("try:\n with locked_engine(cfg): raise AssertionError()\nexcept BlockingIOError: pass")
	if e = r.Close(); e != nil {
		t.Fatal(e)
	}
	r = nil
	python(`import sqlite3
with locked_engine(cfg): pass
with sqlite3.connect((cfg.root.parent / "snapshot.sqlite").as_uri()+"?mode=ro",uri=True) as db:
    assert db.execute("pragma integrity_check").fetchall()==[("ok",)]
    assert not db.execute("pragma foreign_key_check").fetchall()
    assert db.execute("select signature from volume").fetchall()==[(cfg.signature,)]
    assert db.execute("select count(*) from account").fetchone()==(1,)`)
	python("import sqlite3\nwith sqlite3.connect(cfg.database) as db: db.execute(\"update alembic_version set version_num='0006'\")")
	reject(sig)
}
