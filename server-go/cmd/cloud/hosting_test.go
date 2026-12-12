package main

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestConfig(t *testing.T) {
	for _, host := range []string{"0.0.0.0", "::", "192.168.0.2", "example.invalid"} {
		if validate(host, "8000", "dev", "/unused", "", "") == nil {
			t.Fatal(host)
		}
	}
	if validate("127.0.0.1", "8000", "lan", "/unused", "", "") == nil {
		t.Fatal("允许无证书局域网模式")
	}
	if validate("127.0.0.1", "8000", "dev", "/unused", "", "") != nil {
		t.Fatal("无法使用回环地址")
	}
}

func TestLogRotation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "service.log")
	sink := rotatingLog{path: path}
	block := []byte(strings.Repeat("a", 2<<20))
	for range 6 {
		if _, e := sink.Write(block); e != nil {
			t.Fatal(e)
		}
	}
	files, e := filepath.Glob(path + "*")
	if e != nil || len(files) != 5 {
		t.Fatal(files, e)
	}
}
