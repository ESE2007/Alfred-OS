package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const preferredPort = 47251

type instanceInfo struct {
	Port  int    `json:"port"`
	Token string `json:"token"`
	PID   int    `json:"pid"`
}

func main() {
	noBrowser := flag.Bool("no-browser", false, "do not open a window (prints the URL)")
	background := flag.Bool("background", false, "start minimized")
	dataDir := flag.String("data", "", "data directory")
	port := flag.Int("port", 0, "force a port")
	embedded := flag.Bool("embedded", false, "run as the engine of the desktop shell (its lifetime follows --parent-pid)")
	parentPID := flag.Int("parent-pid", 0, "quit when this process ends (used with --embedded)")
	shellURL := flag.String("shell", "", "internal: show this URL in the native window (child process)")
	fetchShell := flag.Bool("fetch-shell", false, "download the WebView2 loader needed for the native window, then exit")
	useEdge := flag.Bool("edge", false, "open the browser app window instead of the native window")
	flag.Parse()
	tuneRuntime()
	if *shellURL != "" {
		dd := *dataDir
		if dd == "" {
			dd = defaultDataDir()
		}
		os.Exit(runShellWindow(*shellURL, dd, *background))
	}
	if *fetchShell {
		dd := *dataDir
		if dd == "" {
			dd = defaultDataDir()
		}
		os.MkdirAll(dd, 0o755)
		initLog(dd)
		if _, err := fetchLoader(dd); err != nil {
			logf("fetch-shell: %v", err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	forceEdge = *useEdge
	files := flag.Args()
	if *dataDir == "" {
		*dataDir = defaultDataDir()
	}
	os.MkdirAll(*dataDir, 0o755)
	initLog(*dataDir)
	abs := []string{}
	for _, f := range files {
		if p, err := filepath.Abs(f); err == nil {
			abs = append(abs, p)
		}
	}
	// already running? forward the files and exit
	if inst := readInstance(*dataDir); inst != nil && alive(inst.Port) {
		body, _ := json.Marshal(map[string]any{"paths": abs})
		req, _ := http.NewRequest("POST", fmt.Sprintf("http://127.0.0.1:%d/api/open", inst.Port), bytes.NewReader(body))
		req.Header.Set("X-Tonada-Token", inst.Token)
		req.Header.Set("Content-Type", "application/json")
		if resp, err := http.DefaultClient.Do(req); err == nil {
			var r struct {
				Clients int `json:"clients"`
			}
			json.NewDecoder(resp.Body).Decode(&r)
			resp.Body.Close()
			if !*noBrowser {
				// The server is alive but no window is connected to it (closed, or the page is dead):
				// open a new window on it instead of silently doing nothing.
				if r.Clients > 0 {
					focusNativeWindow()
				}
				if r.Clients == 0 {
					logf("second launch: server alive without window, opening one")
					u := fmt.Sprintf("http://127.0.0.1:%d/?k=%s", inst.Port, inst.Token)
					if !(nativeWindowWanted(*dataDir, *useEdge) && startNativeDetached(u, *dataDir, *background)) {
						startBrowser(u, *dataDir, *background)
					}
				}
				return
			}
		}
	}

	os.Remove(filepath.Join(*dataDir, "quit.flag"))
	app := NewApp(*dataDir)
	app.embedded = *embedded
	if *embedded && *parentPID > 0 {
		go watchParent(app, *parentPID)
	}
	var ln net.Listener
	var err error
	tryPorts := []int{preferredPort, 0}
	if *port != 0 {
		tryPorts = []int{*port}
	}
	for _, p := range tryPorts {
		ln, err = net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", p))
		if err == nil {
			break
		}
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "cannot listen:", err)
		os.Exit(1)
	}
	app.port = ln.Addr().(*net.TCPAddr).Port
	writeInstance(*dataDir, instanceInfo{app.port, app.token, os.Getpid()})
	defer os.Remove(filepath.Join(*dataDir, "instance.json"))

	logf("start v%s port %d pid %d", appVersion, app.port, os.Getpid())
	app.srv = &http.Server{Handler: app.Handler()}
	go app.srv.Serve(ln)
	safeGo("watchdog", app.watchdog)
	cleanupCache(*dataDir)

	url := fmt.Sprintf("http://127.0.0.1:%d/?k=%s", app.port, app.token)
	if len(abs) > 0 {
		// deliver once the page is connected
		safeGo("open files", func() {
			time.Sleep(2500 * time.Millisecond)
			app.broadcast(map[string]any{"type": "open", "tracks": app.expandPaths(abs)})
		})
		q := ""
		for _, p := range abs {
			q += "&f=" + urlEscape(p)
		}
		url += q
	}
	if *noBrowser {
		fmt.Println(url)
	} else {
		go launchWindow(app, url, *dataDir, *background)
	}
	<-app.quit
	if p := shellProc.Load(); p != nil {
		p.Kill()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	app.srv.Shutdown(ctx)
}

func urlEscape(s string) string {
	var b strings.Builder
	for _, c := range []byte(s) {
		if c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_' || c == '.' || c == '~' {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func readInstance(dir string) *instanceInfo {
	b, err := os.ReadFile(filepath.Join(dir, "instance.json"))
	if err != nil {
		return nil
	}
	var i instanceInfo
	if json.Unmarshal(b, &i) != nil || i.Port == 0 {
		return nil
	}
	return &i
}

func writeInstance(dir string, i instanceInfo) {
	b, _ := json.Marshal(i)
	os.WriteFile(filepath.Join(dir, "instance.json"), b, 0o600)
}

func alive(port int) bool {
	c := http.Client{Timeout: 1500 * time.Millisecond}
	resp, err := c.Get(fmt.Sprintf("http://127.0.0.1:%d/api/hello", port))
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	var v struct{ App string }
	json.NewDecoder(resp.Body).Decode(&v)
	return v.App == "Tonada"
}

// browserArgs / startBrowser: the app window (Edge or Chrome in --app mode with its own profile).
func startBrowser(url, dataDir string, background bool) *exec.Cmd {
	br := findBrowser()
	if br == "" {
		openURL(url)
		return nil
	}
	args := []string{
		"--app=" + url,
		"--user-data-dir=" + filepath.Join(dataDir, "profile"),
		"--autoplay-policy=no-user-gesture-required",
		"--no-first-run", "--no-default-browser-check",
		"--window-size=1240,780",
		"--disable-features=Translate,TranslateUI,msEdgeShoppingUI,msEdgeSidebarV2,CalculateNativeWinOcclusion",
		"--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
		"--hide-crash-restore-bubble",
	}
	if lowEnd() {
		// modest PC: smaller renderer caches, no GPU-heavy extras, fewer background services
		args = append(args, "--enable-low-end-device-mode", "--disable-background-networking", "--disable-component-update",
			"--disable-sync", "--disable-breakpad", "--disable-domain-reliability", "--disable-extensions", "--no-pings",
			"--disk-cache-size=33554432", "--media-cache-size=16777216")
	}
	if background {
		args = append(args, "--start-minimized")
	}
	cmd := exec.Command(br, args...)
	if err := cmd.Start(); err != nil {
		logf("browser start failed: %v", err)
		openURL(url)
		return nil
	}
	return cmd
}

var forceEdge bool

func launchWindow(app *App, url, dataDir string, background bool) {
	if nativeWindowWanted(dataDir, forceEdge) {
		if runNativeShell(app, url, dataDir, background) {
			return
		}
		app.nativeShell.Store(false)
		logf("native window not used, opening the browser window")
	}
	cmd := startBrowser(url, dataDir, background)
	if cmd == nil {
		return
	}
	started := time.Now()
	app.browserUp.Store(true)
	cmd.Wait()
	app.browserUp.Store(false)
	logf("browser process ended after %s", time.Since(started).Round(time.Second))
	// If the browser process handed off and exited immediately the heartbeat keeps us alive;
	// otherwise the window is closed and we quit shortly after.
	time.Sleep(4 * time.Second)
	app.pingMu.Lock()
	recently := time.Since(app.lastPing) < 15*time.Second
	app.pingMu.Unlock()
	if !recently {
		logf("quit: browser exited and no page is pinging")
		app.Quit()
	}
}

func cleanupCache(dir string) {
	for _, sub := range []string{"tc", "drops"} {
		d := filepath.Join(dir, "cache", sub)
		ents, _ := os.ReadDir(d)
		for _, e := range ents {
			if info, err := e.Info(); err == nil && time.Since(info.ModTime()) > 7*24*time.Hour {
				os.Remove(filepath.Join(d, e.Name()))
			}
		}
	}
}

// watchParent quits the engine when the desktop shell that started it is gone (crash, kill).
// On Windows os.Process.Wait blocks until that process ends; any error means "unknown", never "quit".
func watchParent(app *App, pid int) {
	if runtime.GOOS != "windows" {
		// the parent is not necessarily our parent process (Android app): poll it
		for processAlive(pid) {
			time.Sleep(2 * time.Second)
		}
		logf("quit: parent process %d ended", pid)
		app.Quit()
		return
	}
	p, err := os.FindProcess(pid)
	if err != nil {
		return
	}
	if st, err := p.Wait(); err == nil && st != nil {
		logf("quit: parent process %d ended", pid)
		app.Quit()
	}
}

// startNativeDetached opens the native window on an engine that is already running (second launch).
func startNativeDetached(url, dataDir string, background bool) bool {
	exe, err := os.Executable()
	if err != nil || findLoader(dataDir) == "" {
		return false
	}
	args := []string{"--shell", url, "--data", dataDir}
	if background {
		args = append(args, "--background")
	}
	return exec.Command(exe, args...).Start() == nil
}
