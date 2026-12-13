package cloud

import (
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

func (a *request) uploads() any {
	if a.Method == "GET" {
		rows := query(a.db, "select * from upload where owner=? and json_extract(target,'$.device') is ? and (expires>unixepoch() or state in ('publishing','corrupt')) and state in ('open','publishing','conflict','corrupt') order by expires desc", a.owner, nullable(a.device))
		for i, r := range rows {
			rows[i] = publicUpload(r)
		}
		return M{"items": rows}
	}
	name, parent := str(a.body["name"]), str(a.body["parent_id"])
	nameOK(name)
	size := num(a.body["size"])
	sum := a.body["sha256"]
	id := write(a.db, func(tx database) any {
		if strings.HasSuffix(a.URL.Path, "/asset-uploads") {
			kind := str(a.body["kind"])
			require((kind == "video" || kind == "photo") && size > 0, 422)
			return a.once(tx, "asset-upload", a.body, func() any {
				return a.newUpload(tx, a.owner, M{"name": name, "kind": kind, "device": nullable(a.device)}, size, sum)
			})
		}
		return a.once(tx, "upload", M{"name": name, "parent_id": parent, "size": size, "sha256": sum}, func() any {
			visible(tx, a.owner, parent, "", true)
			return a.newUpload(tx, a.owner, M{"name": name, "parent_id": parent, "device": nullable(a.device)}, size, sum)
		})
	})
	return publicUpload(one(a.db, "select * from upload where id=? and owner=?", id, a.owner))
}

func (a *request) transfer() any {
	// 在分配块缓冲之前限制并发，避免连接数决定内存峰值。
	if a.Method == "PATCH" {
		select {
		case a.uploadsInFlight <- struct{}{}:
			defer func() { <-a.uploadsInFlight }()
		case <-a.Context().Done():
			fail(409)
		}
	}
	id := a.PathValue("id")
	defer a.lock(id)()
	row := one(a.db, "select * from upload where id=? and owner=?", id, a.owner)
	t := target(row)
	require(t["device"] == nullable(a.device), 404)
	if (row["state"] == "open" || row["state"] == "conflict") && num(row["expires"]) <= time.Now().Unix() {
		exec(a.db, "update upload set state='expired' where id=?", id)
		fail(410)
	}
	require(row["state"] != "expired", 410)
	switch a.Method {
	case "GET":
		return publicUpload(row)
	case "DELETE":
		require(exec(a.db, "update upload set state='cancelled' where id=? and state in ('open','conflict','cancelled','corrupt')", id) == 1, 409)
		return nil
	case "PATCH":
		require(a.Header.Get("Content-Type") == "application/octet-stream", 415)
		offset, e := strconv.ParseInt(a.Header.Get("Upload-Offset"), 10, 64)
		require(e == nil && offset >= 0 && a.ContentLength > 0, 422)
		data := make([]byte, a.ContentLength)
		_, e = io.ReadFull(a.Body, data)
		require(e == nil, 422)
		if offset != num(row["offset"]) {
			a.w.Header().Set("Upload-Offset", fmt.Sprint(row["offset"]))
		}
		next := a.appendChunk(row, offset, data, a.Header.Get("Upload-Checksum"))
		a.w.Header().Set("Upload-Offset", fmt.Sprint(next))
		return nil
	}
	if strings.HasSuffix(a.URL.Path, "/retarget") {
		require(row["state"] == "conflict" && t["slot"] == nil && t["kind"] == nil, 409)
		nameOK(str(a.body["name"]))
		visible(a.db, a.owner, str(a.body["parent_id"]), "", true)
		t["name"] = a.body["name"]
		t["parent_id"] = a.body["parent_id"]
		exec(a.db, "update upload set target=?,state='publishing' where id=?", encode(t), id)
		return M{"state": "publishing"}
	}
	sum := a.body["sha256"]
	require(sum == nil || validHash.MatchString(str(sum)), 422)
	write(a.db, func(tx database) any { return a.once(tx, "complete", []any{id, sum}, func() any { return id }) })
	return a.publish(row, str(sum))
}

func (a *request) stream(f *os.File, mime, name, etag string) any {
	defer f.Close()
	st, e := f.Stat()
	check(e)
	size := st.Size()
	start, end := int64(0), size
	status := 200
	h := a.w.Header()
	if v := a.Header.Get("Range"); v != "" && (a.Header.Get("If-Range") == "" || a.Header.Get("If-Range") == etag) {
		h.Set("Content-Range", fmt.Sprintf("bytes */%d", size))
		left, right, ok := strings.Cut(strings.TrimPrefix(v, "bytes="), "-")
		require(ok && strings.HasPrefix(v, "bytes=") && size > 0, 416)
		if left != "" {
			start, e = strconv.ParseInt(left, 10, 64)
			require(e == nil && start >= 0 && start < size, 416)
		}
		if right != "" {
			n, e := strconv.ParseInt(right, 10, 64)
			require(e == nil, 416)
			if left == "" {
				require(n > 0, 416)
				start = max(0, size-n)
			} else {
				require(n >= start, 416)
				end = min(size-1, n) + 1
			}
		} else {
			require(left != "", 416)
		}
		h.Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end-1, size))
		status = 206
	}
	if name != "" {
		h.Set("Content-Disposition", "attachment; filename*=UTF-8''"+strings.ReplaceAll(url.QueryEscape(name), "+", "%20"))
	}
	if etag != "" {
		h.Set("ETag", etag)
	}
	h.Set("Accept-Ranges", "bytes")
	h.Set("Content-Type", mime)
	h.Set("Content-Length", fmt.Sprint(end-start))
	a.w.WriteHeader(status)
	if a.Method != "HEAD" {
		_, e = io.CopyN(a.w, io.NewSectionReader(f, start, end-start), end-start)
		if e != nil {
			panic(http.ErrAbortHandler)
		}
	}
	return streamed{}
}

func (s *service) original(owner, id string) *os.File {
	defer s.lock(id)()
	require(find(s.db, "select 1 from blob b join upload u on b.id=u.id where u.owner=? and b.id=? and b.state='ready'", owner, id) != nil, 409)
	return regular(s.file("objects", id, false), os.O_RDONLY)
}

func (a *request) download(n M) any {
	id := str(n["blob"])
	require(id != "", 404)
	return a.stream(a.original(a.owner, id), "application/octet-stream", str(n["name"]), strconv.Quote(str(n["digest"])))
}

func (s *service) registerStorage(m *http.ServeMux) {
	s.routes(m, (*request).uploads, "GET uploads", "POST uploads", "POST asset-uploads")
	s.routes(m, (*request).transfer, "GET uploads/{id}", "PATCH uploads/{id}", "DELETE uploads/{id}", "POST uploads/{id}/complete", "POST uploads/{id}/retarget")
	s.routes(m, func(a *request) any { return a.download(visible(a.db, a.owner, a.PathValue("id"), "", false)) }, "GET nodes/{id}/content")
}
