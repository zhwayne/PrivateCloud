package cloud

import (
	"context"
	"errors"
	"os"
	process "os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCrash(t *testing.T) {
	if point := os.Getenv("PC_CRASH_POINT"); point != "" {
		r, e := OpenRoot(os.Getenv("PC_CRASH_PATH"), os.Getenv("PC_CRASH_SIG"))
		check(e)
		s := service{Root: r, path: filepath.Dir(r.marker.Name()), checkpoint: func(p string) {
			if point == p {
				os.Exit(77)
			}
		}}
		owner := str(one(r.db, "select id from account")["id"])
		id := s.newUpload(r.db, owner, M{"parent_id": owner, "name": "x", "device": nil}, 1, digest("x"))
		row := func() M { return one(r.db, "select * from upload where id=?", id) }
		s.appendChunk(row(), 0, []byte("x"), digest("x"))
		s.publish(row(), "")
		write(r.db, func(tx database) any {
			exec(tx, "delete from node where blob=?", id)
			exec(tx, "update blob set state='deleting' where id=?", id)
			return nil
		})
		s.finishDelete(id)
		t.Fatal("未中断")
	}
	for _, point := range []string{"write", "intent", "linked", "published", "committed", "deleting", "unlinked"} {
		t.Run(point, func(t *testing.T) {
			r, path, sig := newRoot(t)
			r.initializeAdmin(password)
			check(r.Close())
			ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
			defer cancel()
			cmd := process.CommandContext(ctx, os.Args[0], "-test.run=^TestCrash$")
			cmd.Env = []string{"PC_CRASH_POINT=" + point, "PC_CRASH_PATH=" + path, "PC_CRASH_SIG=" + sig}
			out, e := cmd.CombinedOutput()
			var exit *process.ExitError
			if !errors.As(e, &exit) || exit.ExitCode() != 77 {
				t.Fatalf("未到达中断点 %v %s", e, out)
			}
			db, e := OpenRoot(path, sig)
			check(e)
			defer db.Close()
			s := service{Root: db, path: path}
			for range 2 {
				if v := s.reconcile(); len(v) != 0 {
					t.Fatal(v)
				}
			}
			audit(db.db)
			row := one(db.db, "select * from upload")
			id := str(row["id"])
			refs := num(one(db.db, "select count(*) n from node where blob=?", id)["n"])
			switch point {
			case "write":
				st, e := os.Stat(s.file("staging", id, false))
				check(e)
				if refs != 0 || st.Size() != 0 {
					t.Fatal("未确认字节没有回退")
				}
				s.appendChunk(row, 0, []byte("x"), digest("x"))
				s.publish(one(db.db, "select * from upload"), "")
			case "deleting", "unlinked":
				_, e = os.Stat(s.file("objects", id, false))
				if !os.IsNotExist(e) || refs != 0 || find(db.db, "select * from blob") != nil {
					t.Fatal("回收不完整")
				}
				return
			default:
				if refs != 1 {
					t.Fatal("引用计数错误", refs)
				}
			}
			verify(s.file("objects", id, false), 1, digest("x"))
		})
	}
}

func TestConflictAndSharedBlob(t *testing.T) {
	r, path, _ := newRoot(t)
	c := login(t, r)
	up := c.start("Straße", "x")
	c.append(up, 0, "x", 204)
	node := str(c.call("POST", up+"/complete", M{}, 200)["node_id"])
	id := strings.TrimPrefix(up, "uploads/")
	file := filepath.Join(path, "objects", id[:2], id)
	other := c.start("STRASSE", "y")
	c.append(other, 0, "y", 204)
	c.call("POST", other+"/complete", M{}, 409)
	if len(query(r.db, "select * from blob")) != 1 {
		t.Fatal("绑定失败未回滚")
	}
	root := c.call("GET", "nodes", nil, 200)["root_id"]
	c.call("POST", other+"/retarget", M{"parent_id": root, "name": "保留"}, 200)
	c.call("POST", other+"/complete", M{}, 200)
	c.headers.Set("If-Match", "1")
	copyID := str(c.call("POST", "nodes/"+node+"/copies", M{"parent_id": root, "name": "copy"}, 200)["id"])
	for _, k := range []string{node, copyID} {
		c.headers.Set("If-Match", "1")
		c.call("DELETE", "nodes/"+k, nil, 200)
		c.headers.Set("If-Match", "2")
		scope := c.call("GET", "trash/"+k+"/scope", nil, 200)
		c.headers.Set("Confirm-Deletion", str(scope["confirmation"]))
		c.call("DELETE", "trash/"+k, nil, 204)
		_, e := os.Stat(file)
		if k == node && e != nil || k == copyID && !os.IsNotExist(e) {
			t.Fatal("共享对象回收错误", e)
		}
	}
}
