package cloud

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestServePagesFallback(t *testing.T) {
	dist := t.TempDir()
	if e := os.WriteFile(filepath.Join(dist, "index.html"), []byte("shell"), 0600); e != nil {
		t.Fatal(e)
	}
	if e := os.MkdirAll(filepath.Join(dist, "assets"), 0700); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(filepath.Join(dist, "assets", "app.js"), []byte("code"), 0600); e != nil {
		t.Fatal(e)
	}
	handler := servePages(dist)
	for target, want := range map[string]string{
		"/":              "shell",
		"/files/abc":     "shell",
		"/files/a/b/":    "shell",
		"/assets/app.js": "code",
	} {
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, target, nil))
		if recorder.Code != http.StatusOK || recorder.Body.String() != want {
			t.Fatalf("%s: %d %q", target, recorder.Code, recorder.Body.String())
		}
	}
}
