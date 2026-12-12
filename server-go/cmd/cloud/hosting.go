package main

import (
	"crypto/tls"
	"encoding/xml"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
)

func validate(host, port, env, root, cert, key string) error {
	ip := net.ParseIP(host)
	p, e := strconv.Atoi(port)
	if e != nil || p < 1 || p > 65535 || strconv.Itoa(p) != port || (!ip.IsLoopback() && !(env == "lan" && ip.To4() != nil && ip.IsPrivate())) || env == "lan" && cert == "" || (cert == "") != (key == "") {
		return fmt.Errorf("监听地址或证书无效")
	}
	if cert == "" {
		return nil
	}
	for _, path := range []string{cert, key} {
		real, e := filepath.EvalSymlinks(path)
		if e != nil || !filepath.IsAbs(path) || real != path || strings.HasPrefix(path, root+"/") {
			return fmt.Errorf("证书或密钥路径错误")
		}
		for dir := filepath.Dir(path); dir != filepath.Dir(dir); dir = filepath.Dir(dir) {
			if _, e := os.Stat(filepath.Join(dir, "server-go/go.mod")); e == nil {
				return fmt.Errorf("证书或密钥必须在仓库外")
			}
		}
		st, e := os.Stat(path)
		if e != nil || !st.Mode().IsRegular() || path == key && (st.Mode().Perm()&0077 != 0 || int(st.Sys().(*syscall.Stat_t).Uid) != os.Getuid()) {
			return fmt.Errorf("证书或私钥权限错误")
		}
	}
	_, e = tls.LoadX509KeyPair(cert, key)
	return e
}

// 仅生成配置，不加载作业。环境变量使用白名单，避免继承终端中的无关凭证。
func launchd(path string) error {
	exe, e := os.Executable()
	if e != nil {
		return e
	}
	cwd, e := os.Getwd()
	if e != nil {
		return e
	}
	var b strings.Builder
	str := func(v string) { b.WriteString("<string>"); xml.EscapeText(&b, []byte(v)); b.WriteString("</string>") }
	b.WriteString(`<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Label</key><string>local.privatecloud.server</string><key>ProgramArguments</key><array>`)
	str(exe)
	str("serve")
	b.WriteString("</array><key>WorkingDirectory</key>")
	str(cwd)
	b.WriteString("<key>EnvironmentVariables</key><dict>")
	for _, k := range []string{"PC_ENV", "PC_IDENTITY", "PC_ROOT", "PC_CERT", "PC_KEY", "PC_HOST", "PC_PORT", "PC_FFMPEG"} {
		if v := os.Getenv(k); v != "" {
			b.WriteString("<key>" + k + "</key>")
			str(v)
		}
	}
	b.WriteString("</dict><key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict><key>ThrottleInterval</key><integer>60</integer><key>Umask</key><integer>63</integer></dict></plist>")
	f, e := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if e != nil {
		return e
	}
	defer f.Close()
	_, e = io.WriteString(f, b.String())
	return e
}

type rotatingLog struct {
	mu   sync.Mutex
	path string
}

func (l *rotatingLog) Write(b []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	st, e := os.Lstat(l.path)
	if e != nil && !os.IsNotExist(e) {
		return 0, e
	}
	if e == nil {
		if !st.Mode().IsRegular() || st.Sys().(*syscall.Stat_t).Nlink != 1 {
			return 0, fmt.Errorf("日志文件异常")
		}
		if st.Size()+int64(len(b)) > 2<<20 {
			for i := 4; i >= 1; i-- {
				src := l.path
				if i > 1 {
					src += "." + strconv.Itoa(i-1)
				}
				if e := os.Rename(src, l.path+"."+strconv.Itoa(i)); e != nil && !os.IsNotExist(e) {
					return 0, e
				}
			}
		}
	}
	f, e := os.OpenFile(l.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND|syscall.O_NOFOLLOW, 0600)
	if e != nil {
		return 0, e
	}
	defer f.Close()
	return f.Write(b)
}
