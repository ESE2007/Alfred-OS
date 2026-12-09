package main

// The desktop window of Tonada (Windows).
//
// Tonada draws its own window with the WebView2 runtime that ships with Windows 10/11 (the Edge engine), hosted by a
// plain Win32 window written in Go (shell_windows.go, no cgo, no extra libraries to ship). That window runs in a
// child process ("Tonada.exe --shell <url>") so that, whatever happens inside it, the music engine never goes down:
// if the native window cannot start (runtime or loader missing, crash, page never loads) the engine falls back to an
// Edge/Chrome "app" window exactly as before.
//
// The only thing WebView2 needs besides the runtime is Microsoft's tiny WebView2Loader.dll. It cannot be redistributed
// inside this build, so it is fetched once from the official NuGet package (the installer does it, and the app retries
// by itself when it is missing) and cached next to Tonada.exe or in the data folder.

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const loaderName = "WebView2Loader.dll"

// shellExit codes of the child window process
const (
	shellOK       = 0  // the user closed the window
	shellNoNative = 10 // cannot start (no runtime / loader / not Windows): use the browser instead
	shellCrashed  = 12
)

func loaderMachine() (arch string, machine uint16) {
	switch runtime.GOARCH {
	case "386":
		return "x86", 0x14c
	case "arm64":
		return "arm64", 0xaa64
	}
	return "x64", 0x8664
}

// findLoader returns the path of a usable WebView2Loader.dll or "".
func findLoader(dataDir string) string {
	var cands []string
	if exe, err := os.Executable(); err == nil {
		cands = append(cands, filepath.Join(filepath.Dir(exe), loaderName))
	}
	cands = append(cands, filepath.Join(dataDir, "runtime", loaderName))
	_, want := loaderMachine()
	for _, c := range cands {
		if b, err := os.ReadFile(c); err == nil && peMachine(b) == want {
			return c
		}
	}
	return ""
}

// peMachine returns the IMAGE_FILE_HEADER.Machine of a PE file (0 when it is not one).
func peMachine(b []byte) uint16 {
	if len(b) < 0x40 || b[0] != 'M' || b[1] != 'Z' {
		return 0
	}
	off := int(b[0x3c]) | int(b[0x3d])<<8 | int(b[0x3e])<<16 | int(b[0x3f])<<24
	if off < 0 || off+6 > len(b) || string(b[off:off+4]) != "PE\x00\x00" {
		return 0
	}
	return uint16(b[off+4]) | uint16(b[off+5])<<8
}

// extractLoader pulls WebView2Loader.dll for this architecture out of the Microsoft.Web.WebView2 NuGet package.
func extractLoader(pkg []byte) ([]byte, error) {
	zr, err := zip.NewReader(bytes.NewReader(pkg), int64(len(pkg)))
	if err != nil {
		return nil, err
	}
	arch, want := loaderMachine()
	var best *zip.File
	for _, f := range zr.File {
		n := strings.ToLower(strings.ReplaceAll(f.Name, "\\", "/"))
		if !strings.HasSuffix(n, "/"+strings.ToLower(loaderName)) || !strings.Contains(n, "/"+arch+"/") && !strings.Contains(n, "win-"+arch+"/") {
			continue
		}
		if best == nil || strings.HasPrefix(n, "runtimes/") {
			best = f
		}
	}
	if best == nil {
		return nil, errors.New("loader not found in package")
	}
	if best.UncompressedSize64 > 4<<20 {
		return nil, errors.New("unexpected loader size")
	}
	rc, err := best.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	b, err := io.ReadAll(io.LimitReader(rc, 4<<20))
	if err != nil {
		return nil, err
	}
	if peMachine(b) != want {
		return nil, errors.New("loader has the wrong architecture")
	}
	return b, nil
}

var fetchMu sync.Mutex

// shellProc is the native window process while it runs (killed when the engine quits).
var shellProc atomic.Pointer[os.Process]

// fetchLoader downloads the loader (a few MB package from the official NuGet feed) into <data>/runtime.
func fetchLoader(dataDir string) (string, error) {
	fetchMu.Lock()
	defer fetchMu.Unlock()
	if p := findLoader(dataDir); p != "" {
		return p, nil
	}
	cl := &http.Client{Timeout: 100 * time.Second}
	get := func(u string, max int64) ([]byte, error) {
		resp, err := cl.Get(u)
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			return nil, fmt.Errorf("%s: HTTP %d", u, resp.StatusCode)
		}
		return io.ReadAll(io.LimitReader(resp.Body, max))
	}
	const flat = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/"
	versions := []string{"1.0.2210.55", "1.0.1823.32", "1.0.1264.42"}
	if b, err := get(flat+"index.json", 1<<20); err == nil {
		var idx struct{ Versions []string }
		if json.Unmarshal(b, &idx) == nil {
			var stable []string
			for _, v := range idx.Versions {
				if !strings.ContainsAny(v, "-+") {
					stable = append(stable, v)
				}
			}
			sort.Slice(stable, func(i, j int) bool { return verLess(stable[j], stable[i]) }) // newest first
			if len(stable) > 3 {
				stable = stable[:3]
			}
			versions = append(stable, versions...)
		}
	}
	var lastErr error
	for _, v := range versions {
		pkg, err := get(flat+"microsoft.web.webview2/"+v+"/microsoft.web.webview2."+v+".nupkg", 120<<20)
		if err != nil {
			lastErr = err
			continue
		}
		dll, err := extractLoader(pkg)
		if err != nil {
			lastErr = err
			continue
		}
		dir := filepath.Join(dataDir, "runtime")
		os.MkdirAll(dir, 0o755)
		dst := filepath.Join(dir, loaderName)
		tmp := dst + ".tmp"
		if err := os.WriteFile(tmp, dll, 0o644); err != nil {
			return "", err
		}
		if err := os.Rename(tmp, dst); err != nil {
			return "", err
		}
		logf("WebView2 loader %s installed", v)
		return dst, nil
	}
	if lastErr == nil {
		lastErr = errors.New("no version available")
	}
	return "", lastErr
}

func verLess(a, b string) bool {
	pa, pb := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < len(pa) && i < len(pb); i++ {
		x, _ := strconv.Atoi(pa[i])
		y, _ := strconv.Atoi(pb[i])
		if x != y {
			return x < y
		}
	}
	return len(pa) < len(pb)
}

// ---- supervision (engine side) ----

func shellFailFile(dataDir string) string { return filepath.Join(dataDir, "shell-fail.txt") }

func shellFailures(dataDir string) int {
	b, _ := os.ReadFile(shellFailFile(dataDir))
	n, _ := strconv.Atoi(strings.TrimSpace(string(b)))
	return n
}

func setShellFailures(dataDir string, n int) {
	if n <= 0 {
		os.Remove(shellFailFile(dataDir))
		return
	}
	os.WriteFile(shellFailFile(dataDir), []byte(strconv.Itoa(n)), 0o644)
}

// nativeWindowWanted: Windows only, not forced off, and not failing repeatedly.
func nativeWindowWanted(dataDir string, forceEdge bool) bool {
	if runtime.GOOS != "windows" || forceEdge || os.Getenv("TONADA_EDGE") != "" {
		return false
	}
	if _, err := os.Stat(filepath.Join(dataDir, "no-native-window")); err == nil {
		return false
	}
	return shellFailures(dataDir) < 3
}

// runNativeShell shows Tonada in its own window and returns true when that window did its job (it ran and the user
// closed it). It returns false when the caller should open the browser window instead.
func runNativeShell(app *App, url, dataDir string, background bool) bool {
	exe, err := os.Executable()
	if err != nil {
		return false
	}
	if findLoader(dataDir) == "" {
		logf("native window: WebView2 loader missing, fetching it in the background; using the browser window this time")
		go func() {
			if _, err := fetchLoader(dataDir); err != nil {
				logf("native window: cannot fetch the loader: %v", err)
			}
		}()
		return false
	}
	args := []string{"--shell", url, "--data", dataDir}
	if background {
		args = append(args, "--background")
	}
	cmd := exec.Command(exe, args...)
	if err := cmd.Start(); err != nil {
		logf("native window: cannot start: %v", err)
		return false
	}
	started := time.Now()
	shellProc.Store(cmd.Process)
	app.nativeShell.Store(true)
	app.browserUp.Store(true)
	defer app.browserUp.Store(false)
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	pinged := func() bool {
		app.pingMu.Lock()
		defer app.pingMu.Unlock()
		return app.pinged && app.lastPing.After(started)
	}
	tk := time.NewTicker(500 * time.Millisecond)
	defer tk.Stop()
	ready := false
	for !ready {
		select {
		case err := <-done:
			return shellEnded(app, dataDir, err, pinged(), started)
		case <-tk.C:
			if pinged() {
				ready = true
			} else if time.Since(started) > 40*time.Second {
				logf("native window: the page never connected, closing it")
				cmd.Process.Kill()
				<-done
				setShellFailures(dataDir, shellFailures(dataDir)+1)
				return false
			}
		}
	}
	return shellEnded(app, dataDir, <-done, true, started)
}

func shellEnded(app *App, dataDir string, err error, ready bool, started time.Time) bool {
	code := 0
	if err != nil {
		code = shellCrashed
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			code = ee.ExitCode()
		}
	}
	logf("native window ended: code %d after %s (page connected: %v)", code, time.Since(started).Round(time.Second), ready)
	switch {
	case code == shellOK:
		setShellFailures(dataDir, 0)
		app.Quit()
		return true
	case code == shellNoNative:
		return false // e.g. no WebView2 runtime: not a crash, just not available
	default:
		setShellFailures(dataDir, shellFailures(dataDir)+1)
		return false
	}
}
