package main

import (
	"context"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"golang.org/x/term"
	cloud "privatecloud"
)

func main() {
	if e := run(); e != nil {
		log.Fatal(e)
	}
}

func run() error {
	if len(os.Args) < 2 {
		return fmt.Errorf("需要子命令")
	}
	action := os.Args[1]
	path, env, id := os.Getenv("PC_ROOT"), os.Getenv("PC_ENV"), os.Getenv("PC_IDENTITY")
	count, ok := map[string]int{"container": 2, "health": 2, "serve": 2, "migrate": 2, "init": 2, "inspect": 2, "relink": 3, "backup": 3, "verify": 3, "restore": 4, "browser-test": 2, "launchd": 3}[action]
	if !ok || len(os.Args) != count {
		fmt.Fprintln(os.Stderr, "命令或参数数量错误")
		os.Exit(2)
	}
	if action == "health" {
		return health()
	}
	maintain := func(root *cloud.Root) error {
		result, e := cloud.Maintenance(root, os.Args[1:], env)
		if e == nil && result != "" {
			fmt.Println(result)
		}
		return e
	}
	if action == "verify" || action == "restore" {
		return maintain(nil)
	}
	if action == "relink" && !term.IsTerminal(int(os.Stdout.Fd())) {
		return fmt.Errorf("一次性凭证仅允许输出到交互终端")
	}
	host, port := os.Getenv("PC_HOST"), os.Getenv("PC_PORT")
	if host == "" {
		host = "127.0.0.1"
	}
	if port == "" {
		port = "8000"
	}
	if action == "browser-test" {
		dir, e := os.MkdirTemp("", "pc-web")
		if e != nil {
			return e
		}
		defer os.RemoveAll(dir)
		dir, e = filepath.EvalSymlinks(dir)
		if e != nil {
			return e
		}
		host, port, env, path = "127.0.0.1", "18763", "test", filepath.Join(dir, "root")
	}
	cert, key := os.Getenv("PC_CERT"), os.Getenv("PC_KEY")
	if action == "browser-test" {
		cert, key = "", ""
	}
	if e := validate(host, port, env, path, cert, key); e != nil {
		return e
	}
	if action == "init" || action == "browser-test" {
		var e error
		id, e = cloud.Initialize(path, env)
		if e != nil {
			return e
		}
		if action == "init" {
			fmt.Println(id)
			return nil
		}
	}
	if action == "migrate" {
		return cloud.Migrate(path, env+":"+id)
	}
	r, e := cloud.OpenRoot(path, env+":"+id)
	if e != nil {
		return e
	}
	defer r.Close()
	switch action {
	case "launchd":
		if cert == "" {
			return fmt.Errorf("托管需要 HTTPS")
		}
		return launchd(os.Args[2])
	case "inspect", "backup", "relink":
		return maintain(r)
	case "browser-test", "serve", "container":
		if env == "lan" {
			syscall.Umask(0077)
			sink := &rotatingLog{path: filepath.Join(path, "service.log")}
			if _, e := sink.Write(nil); e != nil {
				return e
			}
			log.SetOutput(sink)
		}
	default:
		return fmt.Errorf("未知命令")
	}
	scheme := "http"
	if cert != "" {
		scheme = "https"
	}
	addr := net.JoinHostPort(host, port)
	origin := scheme + "://" + addr
	if scheme == "http" && port == "80" || scheme == "https" && port == "443" {
		if net.ParseIP(host).To4() == nil {
			host = "[" + host + "]"
		}
		origin = scheme + "://" + host
	}
	if action == "container" {
		// 只有专用容器入口接收网桥流量，浏览器 Origin 固定为 Mac 回环地址。
		if _, e := os.Stat("/.dockerenv"); e != nil || env != "dev" || origin != "http://127.0.0.1:8000" {
			return fmt.Errorf("容器只支持本机 127.0.0.1:8000")
		}
		addr = "0.0.0.0:8000"
	}
	lan := os.Getenv("PC_CONTAINER_LAN")
	lanHost := ""
	if lan != "" {
		if action != "container" || !net.ParseIP(lan).IsPrivate() {
			return fmt.Errorf("局域网入口仅允许容器使用私网地址")
		}
		if e := validate(lan, "8443", "lan", path, "/tls/server.crt", "/tls/server.key"); e != nil {
			return e
		}
		lanHost = net.JoinHostPort(lan, "8443")
	}
	// 默认托管容器内的前端构建；隔离验证可用 PC_WEB_DIST 指向其它构建目录。
	dist := "../web/dist"
	if value := os.Getenv("PC_WEB_DIST"); value != "" {
		dist = value
	}
	handler := r.DualHandler(origin, dist, lanHost)
	server := func(address string) *http.Server {
		return &http.Server{Addr: address, Handler: handler, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 2 * time.Minute, IdleTimeout: time.Minute}
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	results := make(chan error, 2)
	servers := []*http.Server{server(addr)}
	if lanHost != "" {
		https := server("0.0.0.0:8443")
		servers = append(servers, https)
		go func() { results <- https.ListenAndServeTLS("/tls/server.crt", "/tls/server.key") }()
	}
	go func() {
		if cert != "" {
			results <- servers[0].ListenAndServeTLS(cert, key)
		} else {
			results <- servers[0].ListenAndServe()
		}
	}()
	select {
	case <-ctx.Done():
	case e = <-results:
	}
	for _, srv := range servers {
		srv.Shutdown(context.Background())
	}
	return e
}

func health() error {
	client := http.Client{Timeout: 2 * time.Second}
	res, e := client.Get("http://127.0.0.1:8000/api/v1/health")
	if e != nil {
		return e
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("服务未就绪 %d", res.StatusCode)
	}
	return nil
}
