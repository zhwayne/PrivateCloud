package cloud

import (
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// servePages 同源托管前端构建产物：真实存在的文件直接返回，其余路径回退到 index.html。
// 前端使用浏览器历史路由，刷新 /files/{id} 这类深层地址时不能返回 404；
// 路径先按干净路径裁剪，保证文件查找不会离开构建目录。
func servePages(dist string) http.Handler {
	files := http.FileServer(http.Dir(dist))
	index := filepath.Join(dist, "index.html")
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rel := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if rel != "" && rel != "." && rel != "index.html" {
			target := filepath.Join(dist, filepath.FromSlash(rel))
			if info, e := os.Stat(target); e == nil && info.Mode().IsRegular() {
				files.ServeHTTP(w, r)
				return
			}
		}
		http.ServeFile(w, r, index)
	})
}
