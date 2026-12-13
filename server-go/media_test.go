package cloud

import (
	"net/http/httptest"
	"os"
	process "os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 视频缩略图：视频预览是分片 MP4，派生档位必须取首帧生成静态封面，
// 否则时间轴里的视频永远没有缩略图。
func TestVideoPosterVariant(t *testing.T) {
	tool := ffmpegTool()
	if _, e := os.Stat(tool); e != nil {
		if _, e := process.LookPath(tool); e != nil {
			t.Skip("缺少 FFmpeg，跳过视频封面验证")
		}
	}
	clip := filepath.Join(t.TempDir(), "clip.mp4")
	out, e := process.Command(tool,
		"-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x240:d=1",
		"-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", clip,
	).CombinedOutput()
	if e != nil {
		t.Skip("无法生成测试视频：" + string(out))
	}
	data, e := os.ReadFile(clip)
	if e != nil {
		t.Fatal(e)
	}

	r, _, _ := newRoot(t)
	c := login(t, r)
	upload := c.start("片段.mp4", string(data))
	c.append(upload, 0, string(data), 204)
	node := c.call("GET", "nodes/"+str(c.call("POST", upload+"/complete", M{}, 200)["node_id"]), nil, 200)

	fetch := func(query string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", origin+"/api/v1/nodes/"+str(node["id"])+"/preview"+query, nil)
		req.Header = c.headers.Clone()
		w := httptest.NewRecorder()
		c.h.ServeHTTP(w, req)
		return w
	}

	var large, small *httptest.ResponseRecorder
	for i := 0; i < 240; i++ {
		if large == nil || large.Code == 202 {
			large = fetch("")
		}
		if small == nil || small.Code == 202 {
			small = fetch("?size=320")
		}
		if large.Code == 200 && small.Code == 200 {
			break
		}
		if large.Code == 415 || small.Code == 415 {
			t.Fatalf("视频预览或封面不可用 large=%d small=%d", large.Code, small.Code)
		}
		time.Sleep(250 * time.Millisecond)
	}
	if large.Code != 200 || small.Code != 200 {
		t.Fatalf("预览未就绪 large=%d small=%d", large.Code, small.Code)
	}
	if large.Header().Get("Content-Type") != "video/mp4" {
		t.Fatal("视频预览应当是 MP4", large.Header().Get("Content-Type"))
	}
	if small.Header().Get("Content-Type") != "image/jpeg" || !strings.HasPrefix(small.Body.String(), "\xff\xd8") {
		t.Fatal("派生封面不是 JPEG", small.Header().Get("Content-Type"))
	}
}
