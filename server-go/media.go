package cloud

import (
	"context"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"log"
	"net/http"
	"os"
	process "os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

var decoder sync.Mutex

// 派生档位只允许固定值：缓存文件数量和键都可预期，不会被任意参数撑爆磁盘。
var previewSizes = map[int]bool{320: true, 640: true}

// 预览地址可能被新版本复用，命中 ETag 前必须重新校验会话、资源归属和当前版本。
const previewCache = "private, no-cache"

func ffmpegTool() string {
	tool := os.Getenv("PC_FFMPEG")
	if tool == "" {
		tool = "ffmpeg"
		if _, e := os.Stat(".tools/ffmpeg"); e == nil {
			tool = filepath.Join(".tools", "ffmpeg")
		}
	}
	return tool
}

// 派生文件用确定性摘要命名，键格式与对象键一致，路径校验和锁都无需放宽。
func (s *service) variantFile(id string, size int) string {
	return s.file("cache", digest(fmt.Sprintf("preview:%s:%d", id, size))[:32], false)
}

// 从已生成的大图预览派生小尺寸，不重新解码原件，也不触碰用户原件。
// 视频预览是分片 MP4，这里取首帧生成静态封面，时间轴里的视频才有缩略图。
func (s *service) derive(owner, id string, size int) {
	decoder.Lock()
	defer decoder.Unlock()
	state := "failed"
	defer func() {
		if x := recover(); x != nil {
			log.Printf("缩略图派生失败 %T", x)
		}
		if _, e := s.db.Exec("update preview_variant set state=? where blob=? and size=?", state, id, size); e != nil {
			log.Printf("缩略图状态写入失败 %T", e)
		}
	}()
	src := regular(s.file("cache", id, false), os.O_RDONLY)
	defer src.Close()
	var head [12]byte
	_, e := src.ReadAt(head[:], 0)
	check(e)
	format := "image2pipe"
	if string(head[4:8]) == "ftyp" {
		format = "mp4"
	}
	tmp := s.variantFile(id, size) + ".tmp"
	out := regular(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY)
	defer out.Close()
	defer os.Remove(tmp)
	scale := fmt.Sprintf("scale=w='min(%d,iw)':h='min(%d,ih)':force_original_aspect_ratio=decrease", size, size)
	args := []string{
		"-nostdin", "-v", "error", "-xerror", "-max_alloc", "134217728",
		"-protocol_whitelist", "fd", "-format_whitelist", format, "-f", format,
		"-i", "fd:", "-map", "0:v:0", "-frames:v", "1", "-vf", scale,
		"-c:v", "mjpeg", "-q:v", "4", "-f", "image2pipe",
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	cmd := process.CommandContext(ctx, ffmpegTool(), append(args, "pipe:1")...)
	cmd.Env = []string{}
	cmd.Stdin = src
	pipe, e := cmd.StdoutPipe()
	check(e)
	check(cmd.Start())
	const limit = 2 << 20
	n, e := io.Copy(out, io.LimitReader(pipe, limit+1))
	if n > limit || e != nil {
		cancel()
	}
	check(cmd.Wait())
	check(e)
	require(n > 0 && n <= limit, 415)
	check(os.Rename(tmp, s.variantFile(id, size)))
	state = "ready"
}

// 生成中返回 202，客户端按 Retry-After 轮询，不阻塞浏览。
func (a *request) pending() any {
	a.w.Header().Set("Retry-After", "1")
	a.w.WriteHeader(202)
	return streamed{}
}

func (a *request) cached(f *os.File, mime, etag string) any {
	h := a.w.Header()
	h.Set("Cache-Control", previewCache)
	h.Set("ETag", etag)
	if a.Header.Get("If-None-Match") == etag {
		f.Close()
		a.w.WriteHeader(http.StatusNotModified)
		return streamed{}
	}
	return a.stream(f, mime, "", etag)
}

func (a *request) variant(id string, size int) any {
	path := a.variantFile(id, size)
	row := find(a.db, "select state from preview_variant where blob=? and size=?", id, size)
	if row == nil {
		exec(a.db, "insert or ignore into preview_variant(blob,size,state) values(?,?,'pending')", id, size)
		row = find(a.db, "select state from preview_variant where blob=? and size=?", id, size)
	}
	require(row["state"] != "failed", 415)
	if _, e := os.Lstat(path); row["state"] != "ready" || os.IsNotExist(e) {
		if exec(a.db, "update preview_variant set state='running',attempts=case when state='ready' then 1 else attempts+1 end where blob=? and size=? and state in ('pending','ready')", id, size) == 1 {
			a.jobs.Add(1)
			go func() { defer a.jobs.Done(); a.derive(a.owner, id, size) }()
		}
		return a.pending()
	}
	return a.cached(regular(path, os.O_RDONLY), "image/jpeg", fmt.Sprintf("%q", fmt.Sprintf("%s-%d", id, size)))
}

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
	cmd := process.CommandContext(ctx, ffmpegTool(), append(args, "pipe:1")...)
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
	size := 0
	if v := a.URL.Query().Get("size"); v != "" {
		n, e := strconv.Atoi(v)
		require(e == nil && previewSizes[n], 422)
		size = n
	}
	path := a.file("cache", id, false)
	row := one(a.db, "select p.state from preview p join blob b on b.id=p.blob join upload u on u.id=b.id where p.blob=? and u.owner=? and b.state='ready'", id, a.owner)
	require(row["state"] != "failed", 415)
	if _, e := os.Lstat(path); row["state"] != "ready" || os.IsNotExist(e) {
		if exec(a.db, "update preview set state='running',attempts=case when state='ready' then 1 else attempts+1 end where blob=? and state in ('pending','ready')", id) == 1 {
			a.jobs.Add(1)
			go func() { defer a.jobs.Done(); a.generate(a.owner, id) }()
		}
		return a.pending()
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
	// 视频预览没有可派生的静态缩略图，这里改为取首帧生成封面，
	// 调用方仍可用大图或播放副本查看视频本身。
	if size > 0 {
		f.Close()
		return a.variant(id, size)
	}
	if !importNode {
		return a.cached(f, mime, fmt.Sprintf("%q", id))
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
	exec(s.db, "update preview_variant set state=case when attempts>=2 then 'failed' else 'pending' end where state='running'")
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
