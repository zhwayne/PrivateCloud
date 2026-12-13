package cloud

import (
	"context"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"log"
	"net/http"
	"os"
	process "os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

var decoder sync.Mutex

func (s *service) generate(owner, id string) {
	// 单 worker 限制解码内存。输入固定为已授权原件的文件描述符，禁用网络和外部引用。
	decoder.Lock()
	defer decoder.Unlock()
	state := "failed"
	defer func() {
		if x := recover(); x != nil {
			log.Printf("预览失败 %T", x)
		}
		if _, e := s.db.Exec("update preview set state=? where blob=?", state, id); e != nil {
			log.Printf("预览状态写入失败 %T", e)
		}
	}()
	src := s.original(owner, id)
	defer src.Close()
	var head [16]byte
	_, e := src.ReadAt(head[:], 0)
	check(e)
	movie := string(head[4:8]) == "ftyp"
	video := movie && !strings.Contains("heic heix mif1 hevc avif", string(head[8:12]))
	format := "mov"
	if !video {
		st, e := src.Stat()
		check(e)
		require(st.Size() <= 64<<20, 415)
		if !movie {
			cfg, kind, e := image.DecodeConfig(io.NewSectionReader(src, 0, st.Size()))
			check(e)
			require(int64(cfg.Width)*int64(cfg.Height) <= 24000000, 415)
			format = map[string]string{"png": "png_pipe", "jpeg": "jpeg_pipe"}[kind]
			require(format != "", 415)
		}
	}
	tmp := s.file("cache", key(), false) + ".tmp"
	out := regular(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY)
	defer out.Close()
	defer os.Remove(tmp)
	args := []string{"-nostdin", "-v", "error", "-xerror", "-max_alloc", "134217728", "-protocol_whitelist", "fd", "-format_whitelist", format, "-f", format}
	if movie {
		args = append(args, "-enable_drefs", "0")
	}
	args = append(args, "-threads", "2", "-max_pixels", "24000000", "-fd", "0", "-i", "fd:", "-map", "0:v:0", "-map_metadata", "-1", "-map_chapters", "-1", "-threads", "2")
	limit := 12 * time.Second
	size := int64(4 << 20)
	if video {
		limit = 45 * time.Second
		size = 32 << 20
		args = append(args, "-map", "0:a:0?", "-t", "60", "-vf", "scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4")
	} else {
		args = append(args, "-frames:v", "1", "-vf", "scale=w='min(1600,iw)':h='min(1600,ih)':force_original_aspect_ratio=decrease", "-c:v", "mjpeg", "-q:v", "3", "-f", "image2pipe")
	}
	ctx, cancel := context.WithTimeout(context.Background(), limit)
	defer cancel()
	tool := os.Getenv("PC_FFMPEG")
	if tool == "" {
		tool = "ffmpeg"
		if _, e := os.Stat(".tools/ffmpeg"); e == nil {
			tool = filepath.Join(".tools", "ffmpeg")
		}
	}
	cmd := process.CommandContext(ctx, tool, append(args, "pipe:1")...)
	cmd.Env = []string{}
	cmd.Stdin = src
	pipe, e := cmd.StdoutPipe()
	check(e)
	check(cmd.Start())
	n, e := io.Copy(out, io.LimitReader(pipe, size+1))
	if n > size || e != nil {
		cancel()
	}
	check(cmd.Wait())
	check(e)
	require(n > 0 && n <= size, 415)
	defer s.lock(id)()
	require(find(s.db, "select 1 from blob where id=? and state='ready'", id) != nil, 404)
	check(os.Rename(tmp, s.file("cache", id, false)))
	state = "ready"
}

func (a *request) preview(id string, importNode bool) any {
	require(id != "", 404)
	path := a.file("cache", id, false)
	row := one(a.db, "select p.state from preview p join blob b on b.id=p.blob join upload u on u.id=b.id where p.blob=? and u.owner=? and b.state='ready'", id, a.owner)
	require(row["state"] != "failed", 415)
	if _, e := os.Lstat(path); row["state"] != "ready" || os.IsNotExist(e) {
		if exec(a.db, "update preview set state='running',attempts=case when state='ready' then 1 else attempts+1 end where blob=? and state in ('pending','ready')", id) == 1 {
			a.jobs.Add(1)
			go func() { defer a.jobs.Done(); a.generate(a.owner, id) }()
		}
		a.w.Header().Set("Retry-After", "1")
		a.w.WriteHeader(202)
		return streamed{}
	}
	f := regular(path, os.O_RDONLY)
	var h [12]byte
	_, e := f.ReadAt(h[:], 0)
	if e != nil {
		f.Close()
		fail(415)
	}
	mime, kind := "image/jpeg", "photo"
	if string(h[4:8]) == "ftyp" {
		mime, kind = "video/mp4", "video"
	} else if h[0] != 255 || h[1] != 216 {
		f.Close()
		fail(415)
	}
	if !importNode {
		return a.stream(f, mime, "", "")
	}
	f.Close()
	node := a.PathValue("id")
	rev := a.version()
	return write(a.db, func(tx database) any {
		return a.once(tx, "import", []any{node, rev}, func() any {
			n := visible(tx, a.owner, node, "", false)
			require(n["revision"] == rev, 412)
			require(n["blob"] == id && n["state"] == "ready", 409)
			asset := createMedia(tx, a.owner, kind, n["name"], n["size"], n["digest"], id)
			return M{"id": asset}
		})
	})
}

func (s *service) registerMedia(m *http.ServeMux) {
	exec(s.db, "update preview set state=case when attempts>=2 then 'failed' else 'pending' end where state='running'")
	s.routes(m, func(a *request) any {
		n := visible(a.db, a.owner, a.PathValue("id"), "", false)
		if a.Method == "POST" {
			require(n["revision"] == a.version(), 412)
		}
		return a.preview(str(n["blob"]), a.Method == "POST")
	}, "GET nodes/{id}/preview", "POST nodes/{id}/import")
}

// 网盘导入和直接上传共用资产发布逻辑，引用已经校验的对象。
func createMedia(tx database, owner, kind string, name, size, sum any, id string) string {
	asset := key()
	exec(tx, "insert into asset(id,owner,source,local_id,kind,version,metadata) values(?,?,?,?,?,1,'{}')", asset, owner, "cloud:"+owner, asset, kind)
	exec(tx, "insert into resource(id,asset,local_id,version,resource_key,role,name,media_type,position,size,digest,blob) values(?,?,?,1,'original',?,?,'application/octet-stream',0,?,?,?)", key(), asset, asset, kind, name, size, sum, id)
	return asset
}
