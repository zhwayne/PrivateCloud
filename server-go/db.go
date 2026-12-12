package cloud

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"syscall"

	"modernc.org/sqlite"
)

type M = map[string]any
type database interface {
	Query(string, ...any) (*sql.Rows, error)
	Exec(string, ...any) (sql.Result, error)
}

type failure struct {
	status  int
	code    string
	details M
}

func fail(n int) { panic(failure{n, "", M{}}) }
func require(ok bool, n int) {
	if !ok {
		fail(n)
	}
}

// 仅在请求或维护命令边界捕获失败，栈展开时先回滚未提交事务。
func check(e error) {
	if e == nil {
		return
	}
	var se *sqlite.Error
	if errors.Is(e, syscall.ENOSPC) || errors.As(e, &se) && se.Code() == 13 {
		fail(507)
	}
	if errors.As(e, &se) && se.Code()&255 == 19 {
		fail(409)
	}
	panic(e)
}

func exec(db database, q string, args ...any) int64 {
	res, e := db.Exec(q, args...)
	check(e)
	n, e := res.RowsAffected()
	check(e)
	return n
}

func query(db database, q string, args ...any) []M {
	rows, e := db.Query(q, args...)
	check(e)
	defer rows.Close()
	cols, e := rows.Columns()
	check(e)
	list := []M{}
	for rows.Next() {
		vals := make([]any, len(cols))
		dest := make([]any, len(cols))
		for i := range vals {
			dest[i] = &vals[i]
		}
		check(rows.Scan(dest...))
		m := M{}
		for i, k := range cols {
			m[k] = vals[i]
		}
		list = append(list, m)
	}
	check(rows.Err())
	return list
}

func find(db database, q string, args ...any) M {
	rows := query(db, q, args...)
	if len(rows) == 0 {
		return nil
	}
	return rows[0]
}

func one(db database, q string, args ...any) M {
	m := find(db, q, args...)
	require(m != nil, 404)
	return m
}

func write(db *sql.DB, fn func(database) any) any {
	tx, e := db.Begin()
	check(e)
	defer tx.Rollback()
	result := fn(tx)
	check(tx.Commit())
	return result
}

func encode(x any) string { b, e := json.Marshal(x); check(e); return string(b) }
func str(x any) string    { v, _ := x.(string); return v }
func num(x any) int64 {
	switch v := x.(type) {
	case int64:
		return v
	case json.Number:
		n, e := v.Int64()
		require(e == nil, 422)
		return n
	case int:
		return int64(v)
	}
	fail(422)
	return 0
}

func protect(fn func() any) (v any, err error) {
	defer func() {
		if x := recover(); x != nil {
			err = fmt.Errorf("%v", x)
		}
	}()
	return fn(), nil
}
