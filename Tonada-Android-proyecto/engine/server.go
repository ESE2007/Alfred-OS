package main

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"crypto/rand"
	"crypto/sha1"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

//go:embed web
var webFS embed.FS

const appVersion = "1.4.4"

type App struct {
	dataDir string
	lib     *Library
	token   string
	port    int
	srv     *http.Server

	kvMu sync.Mutex

	subMu sync.Mutex
	subs  map[chan []byte]bool

	nativeShell atomic.Bool // the app window is our own native window (its process decides when we quit)
	boot        string      // random per start: lets the page tell "same engine" from "engine restarted"
	embedded  bool        // engine of the desktop shell: its lifetime is the shell's, no heartbeat rules
	browserUp atomic.Bool // the app window's browser process is running (see launchWindow)

	pingMu   sync.Mutex
	lastPing time.Time
	pinged   bool
	byeAt    time.Time
	title    string // page title, mirrored into the native window caption

	quit chan struct{}
	once sync.Once

	tcMu sync.Mutex
}

func newToken() string {
	b := make([]byte, 16)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// loadToken keeps the session token stable across restarts, so a window that is still open
// when the server restarts (update, crash) can reconnect on its own instead of getting 401s.
func loadToken(dir string) string {
	p := filepath.Join(dir, "token")
	if b, err := os.ReadFile(p); err == nil {
		t := strings.TrimSpace(string(b))
		if len(t) == 32 {
			if _, err := hex.DecodeString(t); err == nil {
				return t
			}
		}
	}
	t := newToken()
	os.WriteFile(p, []byte(t), 0o600)
	return t
}

func NewApp(dataDir string) *App {
	os.MkdirAll(filepath.Join(dataDir, "kv"), 0o755)
	os.MkdirAll(filepath.Join(dataDir, "notes"), 0o755)
	return &App{boot: fmt.Sprintf("%x", time.Now().UnixNano()), dataDir: dataDir, lib: NewLibrary(dataDir), token: loadToken(dataDir), subs: map[chan []byte]bool{}, quit: make(chan struct{})}
}

func (a *App) Quit() {
	a.once.Do(func() {
		// tells the native window this exit is on purpose (so it just closes instead of relaunching Tonada)
		os.WriteFile(filepath.Join(a.dataDir, "quit.flag"), []byte(fmt.Sprint(time.Now().Unix())), 0o644)
		close(a.quit)
	})
}

// ---------------------------------------------------------------------------------------------
// helpers

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(v)
}

func httpErr(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(map[string]any{"error": msg})
}

func readBody(r *http.Request, v any) error {
	return json.NewDecoder(io.LimitReader(r.Body, 64<<20)).Decode(v)
}

func (a *App) broadcast(v any) {
	b, _ := json.Marshal(v)
	a.subMu.Lock()
	for c := range a.subs {
		select {
		case c <- b:
		default:
		}
	}
	a.subMu.Unlock()
}

var kvNameOK = func(s string) bool {
	if s == "" || len(s) > 64 {
		return false
	}
	for _, c := range s {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-') {
			return false
		}
	}
	return true
}

func ffmpegPath() string {
	exe, _ := os.Executable()
	names := []string{"ffmpeg"}
	if runtime.GOOS == "windows" {
		names = []string{"ffmpeg.exe"}
	}
	for _, n := range names {
		if p := filepath.Join(filepath.Dir(exe), n); fileExists(p) {
			return p
		}
		if isAndroid() {
			continue // no PATH on Android (and no ffmpeg unless bundled next to the engine)
		}
		if p, err := exec.LookPath(n); err == nil {
			return p
		}
	}
	return ""
}

func fileExists(p string) bool { st, err := os.Stat(p); return err == nil && !st.IsDir() }

// ---------------------------------------------------------------------------------------------
// routing

func (a *App) Handler() http.Handler {
	mux := http.NewServeMux()
	sub, _ := fs.Sub(webFS, "web")
	static := http.FileServer(http.FS(sub))
	etags := staticETags(sub)
	mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" || r.URL.Path == "/index.html" {
			w.Header().Set("Cache-Control", "no-store")
		} else if et, ok := etags[r.URL.Path]; ok {
			// embedded files carry no mtime: give them a content ETag so the browser revalidates (304)
			// instead of downloading and re-parsing every script on each start, and can reuse its compiled-code cache.
			w.Header().Set("ETag", et)
			w.Header().Set("Cache-Control", "no-cache")
		}
		static.ServeHTTP(w, r)
	}))
	mux.HandleFunc("/api/hello", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{"app": "Tonada", "version": appVersion, "boot": a.boot})
	})
	mux.HandleFunc("/api/caps", a.hCaps)
	mux.HandleFunc("/api/events", a.hEvents)
	mux.HandleFunc("/api/ping", func(w http.ResponseWriter, r *http.Request) {
		a.pingMu.Lock()
		a.lastPing, a.pinged, a.byeAt = time.Now(), true, time.Time{}
		a.pingMu.Unlock()
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("/api/bye", func(w http.ResponseWriter, r *http.Request) {
		a.pingMu.Lock()
		a.byeAt = time.Now()
		a.pingMu.Unlock()
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("/api/quit", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, map[string]any{"ok": true}); go a.Quit() })
	mux.HandleFunc("/api/power", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Action string }
		if r.Method != "POST" || json.NewDecoder(io.LimitReader(r.Body, 1024)).Decode(&in) != nil {
			httpErr(w, 400, "bad request")
			return
		}
		if err := powerAction(in.Action); err != nil {
			httpErr(w, 400, "not available")
			return
		}
		logf("power action: %s", in.Action)
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("/api/title", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			var in struct{ T string }
			if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&in) == nil {
				a.pingMu.Lock()
				a.title = in.T
				a.pingMu.Unlock()
			}
		}
		a.pingMu.Lock()
		t := a.title
		a.pingMu.Unlock()
		writeJSON(w, map[string]any{"t": t})
	})
	mux.HandleFunc("/api/open", a.hOpen)
	mux.HandleFunc("/api/lib", a.hLib)
	mux.HandleFunc("/api/scan", a.hScan)
	mux.HandleFunc("/api/adhoc", a.hAdhoc)
	mux.HandleFunc("/api/fingerprint", a.hFingerprint)
	mux.HandleFunc("/api/kv/", a.hKV)
	mux.HandleFunc("/audio/", a.hAudio)
	mux.HandleFunc("/art/", a.hArt)
	mux.HandleFunc("/api/tags/save", a.hTagsSave)
	mux.HandleFunc("/api/tags/", a.hTags)
	mux.HandleFunc("/api/fs", a.hFS)
	mux.HandleFunc("/api/fsop", a.hFSOp)
	mux.HandleFunc("/api/reveal", a.hReveal)
	mux.HandleFunc("/api/uninstall", a.hUninstall)
	mux.HandleFunc("/api/lyrics/save", a.hLyricsSave)
	mux.HandleFunc("/api/lyrics/", a.hLyrics)
	mux.HandleFunc("/api/notes/", a.hNotes)
	mux.HandleFunc("/api/save", a.hSave)
	mux.HandleFunc("/api/file", a.hFile)
	mux.HandleFunc("/api/readtext", a.hReadText)
	mux.HandleFunc("/api/m3u", a.hM3U)
	mux.HandleFunc("/api/m3u/export", a.hM3UExport)
	mux.HandleFunc("/api/backup/create", a.hBackupCreate)
	mux.HandleFunc("/api/backup/inspect", a.hBackupInspect)
	mux.HandleFunc("/api/backup/part", a.hBackupPart)
	mux.HandleFunc("/api/backup/restore", a.hBackupRestore)
	mux.HandleFunc("/api/cut", a.hCut)
	mux.HandleFunc("/api/upload", a.hUpload)
	return a.guard(mux)
}

// guard enforces host check + session token.
func (a *App) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if e := recover(); e != nil {
				if e == http.ErrAbortHandler {
					panic(e)
				}
				logf("PANIC %s %s: %v\n%s", r.Method, r.URL.Path, e, debug.Stack())
				defer func() { recover() }()
				httpErr(w, 500, fmt.Sprint("internal error: ", e))
			}
		}()
		host := r.Host
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		if host != "127.0.0.1" && host != "localhost" {
			http.Error(w, "forbidden", 403)
			return
		}
		if o := r.Header.Get("Origin"); o != "" && !strings.HasPrefix(o, "http://127.0.0.1:") && !strings.HasPrefix(o, "http://localhost:") {
			http.Error(w, "forbidden", 403)
			return
		}
		if r.URL.Path == "/api/hello" {
			next.ServeHTTP(w, r)
			return
		}
		ok := false
		if c, err := r.Cookie("tk"); err == nil && c.Value == a.token {
			ok = true
		}
		if r.Header.Get("X-Tonada-Token") == a.token {
			ok = true
		}
		if k := r.URL.Query().Get("k"); k == a.token && (r.URL.Path == "/" || r.URL.Path == "/index.html") {
			http.SetCookie(w, &http.Cookie{Name: "tk", Value: a.token, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode})
			ok = true
		}
		if !ok {
			http.Error(w, "unauthorized", 401)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// ---------------------------------------------------------------------------------------------
// small handlers

func (a *App) hCaps(w http.ResponseWriter, r *http.Request) {
	home, _ := os.UserHomeDir()
	music := filepath.Join(home, "Music")
	if st, err := os.Stat(music); err != nil || !st.IsDir() {
		music = home
	}
	writeJSON(w, map[string]any{
		"os": runtime.GOOS, "version": appVersion, "ffmpeg": ffmpegPath() != "", "home": home, "music": music, "canUninstall": uninstallerPath() != "",
		"dataDir": a.dataDir, "sep": string(filepath.Separator), "lang": os.Getenv("LANG"),
		"downloads": filepath.Join(home, "Downloads"), "desktop": filepath.Join(home, "Desktop"),
		"documents": filepath.Join(home, "Documents"), "lowEnd": lowEnd(), "cpus": runtime.NumCPU(), "power": canPower,
	})
}

func (a *App) hEvents(w http.ResponseWriter, r *http.Request) {
	fl, ok := w.(http.Flusher)
	if !ok {
		httpErr(w, 500, "no streaming")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	ch := make(chan []byte, 16)
	a.subMu.Lock()
	a.subs[ch] = true
	a.subMu.Unlock()
	defer func() { a.subMu.Lock(); delete(a.subs, ch); a.subMu.Unlock() }()
	fmt.Fprint(w, ": hi\n\n")
	fl.Flush()
	tk := time.NewTicker(15 * time.Second)
	defer tk.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case b := <-ch:
			fmt.Fprintf(w, "data: %s\n\n", b)
			fl.Flush()
		case <-tk.C:
			fmt.Fprint(w, ": ka\n\n")
			fl.Flush()
		}
	}
}

func (a *App) hOpen(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Paths []string `json:"paths"`
	}
	readBody(r, &req)
	tracks := a.expandPaths(req.Paths)
	a.broadcast(map[string]any{"type": "open", "tracks": tracks})
	a.subMu.Lock()
	clients := len(a.subs)
	a.subMu.Unlock()
	writeJSON(w, map[string]any{"ok": true, "n": len(tracks), "clients": clients})
}

// expandPaths turns files / folders / playlists into tracks (adhoc when not in library).
func (a *App) expandPaths(paths []string) []*Track {
	var out []*Track
	seen := map[string]bool{}
	add := func(p string) {
		if t := a.lib.AddAdhoc(p); t != nil && !seen[t.ID] {
			seen[t.ID] = true
			out = append(out, t)
		}
	}
	for _, p := range paths {
		p = strings.Trim(p, "\"")
		st, err := os.Stat(p)
		if err != nil {
			continue
		}
		if st.IsDir() {
			var files []string
			filepath.WalkDir(p, func(q string, d fs.DirEntry, e error) error {
				if e == nil && !d.IsDir() && isAudioFile(d.Name()) {
					files = append(files, q)
				}
				return nil
			})
			sort.Strings(files)
			for _, f := range files {
				add(f)
			}
		} else if isPlaylistFile(p) {
			for _, t := range a.readPlaylistFile(p) {
				if !seen[t.ID] {
					seen[t.ID] = true
					out = append(out, t)
				}
			}
		} else if isAudioFile(p) {
			add(p)
		}
	}
	return out
}

func (a *App) hLib(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	gz := a.lib.LibGz()
	if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		w.Header().Set("Content-Encoding", "gzip")
		w.Write(gz)
		return
	}
	zr, err := gzip.NewReader(bytes.NewReader(gz))
	if err != nil {
		httpErr(w, 500, "lib")
		return
	}
	io.Copy(w, zr)
}

func (a *App) hScan(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var o ScanOpts
		readBody(r, &o)
		if len(o.Roots) == 0 {
			httpErr(w, 400, "no roots")
			return
		}
		safeGo("scan", func() {
			a.lib.Scan(o)
			a.broadcast(map[string]any{"type": "scan-done"})
		})
		time.Sleep(30 * time.Millisecond)
	}
	writeJSON(w, a.lib.Status())
}

func (a *App) hAdhoc(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Paths []string `json:"paths"`
	}
	readBody(r, &req)
	writeJSON(w, map[string]any{"tracks": a.expandPaths(req.Paths)})
}

// KV store -------------------------------------------------------------------------------------

func (a *App) hKV(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/api/kv/")
	if !kvNameOK(name) {
		httpErr(w, 400, "bad name")
		return
	}
	p := filepath.Join(a.dataDir, "kv", name+".json")
	a.kvMu.Lock()
	defer a.kvMu.Unlock()
	switch r.Method {
	case http.MethodGet:
		b, err := os.ReadFile(p)
		if err != nil {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte("null"))
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Write(b)
	case http.MethodPut, http.MethodPost:
		b, err := io.ReadAll(io.LimitReader(r.Body, 256<<20))
		if err != nil || !json.Valid(b) {
			httpErr(w, 400, "invalid json")
			return
		}
		if err := atomicWrite(p, b); err != nil {
			httpErr(w, 500, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	default:
		httpErr(w, 405, "method")
	}
}

// Audio ----------------------------------------------------------------------------------------

func (a *App) hAudio(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/audio/")
	if i := strings.IndexByte(id, '.'); i >= 0 {
		id = id[:i]
	}
	t := a.lib.Get(id)
	if t == nil {
		http.NotFound(w, r)
		return
	}
	path := t.Path
	if r.URL.Query().Get("tc") == "1" {
		p, err := a.transcode(t)
		if err != nil {
			httpErr(w, 415, err.Error())
			return
		}
		path = p
		w.Header().Set("Content-Type", "audio/wav")
	}
	f, err := os.Open(path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	st, _ := f.Stat()
	w.Header().Set("Cache-Control", "no-cache")
	if w.Header().Get("Content-Type") == "" {
		w.Header().Set("Content-Type", audioMIME(t.Path))
	}
	http.ServeContent(w, r, filepath.Base(path), st.ModTime(), f)
}

func audioMIME(p string) string {
	switch strings.ToLower(filepath.Ext(p)) {
	case ".mp3", ".mp2":
		return "audio/mpeg"
	case ".flac":
		return "audio/flac"
	case ".ogg", ".oga":
		return "audio/ogg"
	case ".opus":
		return "audio/ogg; codecs=opus"
	case ".m4a", ".m4b", ".mp4", ".aac":
		return "audio/mp4"
	case ".wav":
		return "audio/wav"
	case ".weba":
		return "audio/webm"
	}
	return "application/octet-stream"
}

// Artwork --------------------------------------------------------------------------------------

func (a *App) hArt(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/art/")
	t := a.lib.Get(id)
	if t == nil {
		http.NotFound(w, r)
		return
	}
	q := r.URL.Query()
	size, _ := strconv.Atoi(q.Get("s"))
	useFolder := q.Get("f") != "0"
	var names []string
	if n := q.Get("n"); n != "" {
		names = strings.Split(n, ",")
	}
	cacheKey := fmt.Sprintf("%s-%d-%d-%d-%s", id, t.MTime, size, b2i(useFolder), hex.EncodeToString([]byte(q.Get("n"))))
	if len(cacheKey) > 120 {
		cacheKey = cacheKey[:120]
	}
	cp := filepath.Join(a.dataDir, "cache", "art", cacheKey+".jpg")
	w.Header().Set("Cache-Control", "private, max-age=3600")
	if size > 0 {
		if b, err := os.ReadFile(cp); err == nil {
			w.Header().Set("Content-Type", "image/jpeg")
			w.Write(b)
			return
		}
	}
	data, mime, ok := ArtFor(t, useFolder, names)
	if !ok {
		http.NotFound(w, r)
		return
	}
	if size > 0 {
		if th, ok := Thumbnail(data, size); ok {
			atomicWrite(cp, th)
			w.Header().Set("Content-Type", "image/jpeg")
			w.Write(th)
			return
		}
	}
	w.Header().Set("Content-Type", mime)
	w.Write(data)
}

// Tags -----------------------------------------------------------------------------------------

func (a *App) hTags(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/api/tags/")
	t := a.lib.Get(id)
	if t == nil {
		httpErr(w, 404, "not found")
		return
	}
	d := ReadDetails(t.Path)
	m, _ := ReadMeta(t.Path)
	writeJSON(w, map[string]any{"track": t, "lyrics": d.Lyrics, "synced": d.SyncedLyrics, "comment": d.Comment, "hasArt": d.Pic != nil, "meta": m})
}

func (a *App) hTagsSave(w http.ResponseWriter, r *http.Request) {
	var req struct {
		IDs       []string          `json:"ids"`
		Fields    map[string]string `json:"fields"`
		Art       string            `json:"art"`
		ArtRemove bool              `json:"artRemove"`
	}
	if err := readBody(r, &req); err != nil {
		httpErr(w, 400, err.Error())
		return
	}
	e := &TagEdit{Fields: req.Fields, ArtRemove: req.ArtRemove}
	if req.Art != "" {
		e.Art = decodeDataURL(req.Art)
		e.ArtSet = len(e.Art) > 0
	}
	var updated []*Track
	errs := map[string]string{}
	for _, id := range req.IDs {
		t := a.lib.Get(id)
		if t == nil {
			errs[id] = "not found"
			continue
		}
		var err error
		for try := 0; try < 6; try++ {
			if err = WriteTags(t.Path, e); err == nil {
				break
			}
			time.Sleep(250 * time.Millisecond)
		}
		if err != nil {
			errs[id] = err.Error()
			continue
		}
		if nt := a.lib.Refresh(t.Path); nt != nil {
			updated = append(updated, nt)
		}
	}
	a.lib.save()
	writeJSON(w, map[string]any{"tracks": updated, "errors": errs})
}

// File system ----------------------------------------------------------------------------------

type fsEntry struct {
	Name  string `json:"name"`
	Path  string `json:"path"`
	Dir   bool   `json:"dir"`
	Size  int64  `json:"size"`
	MTime int64  `json:"mtime"`
}

func listDrives() []fsEntry {
	var out []fsEntry
	if runtime.GOOS == "windows" {
		for c := 'A'; c <= 'Z'; c++ {
			p := string(c) + ":\\"
			if _, err := os.Stat(p); err == nil {
				out = append(out, fsEntry{Name: string(c) + ":", Path: p, Dir: true})
			}
		}
	} else if isAndroid() {
		out = androidVolumes()
	} else {
		out = append(out, fsEntry{Name: "/", Path: "/", Dir: true})
	}
	return out
}

// isAndroid: the Android app runs this same engine as a plain Linux program and says so with TONADA_ANDROID=1.
func isAndroid() bool { return runtime.GOOS == "linux" && os.Getenv("TONADA_ANDROID") != "" }

func (a *App) hFS(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	p := q.Get("path")
	files := q.Get("files") == "1"
	hidden := q.Get("hidden") == "1"
	exts := map[string]bool{}
	for _, e := range strings.Split(q.Get("exts"), ",") {
		if e = strings.TrimSpace(strings.ToLower(e)); e != "" {
			exts["."+strings.TrimPrefix(e, ".")] = true
		}
	}
	audioOnly := q.Get("audio") == "1"
	home, _ := os.UserHomeDir()
	places := []fsEntry{{Name: "Home", Path: home, Dir: true}}
	for _, n := range []string{"Music", "Download", "Downloads", "Documents", "Desktop"} {
		pp := filepath.Join(home, n)
		if st, err := os.Stat(pp); err == nil && st.IsDir() {
			places = append(places, fsEntry{Name: n, Path: pp, Dir: true})
		}
	}
	res := map[string]any{"drives": listDrives(), "places": places}
	if p == "" {
		res["path"] = ""
		res["entries"] = listDrives()
		writeJSON(w, res)
		return
	}
	p = filepath.Clean(p)
	ents, err := os.ReadDir(p)
	if err != nil {
		httpErr(w, 404, err.Error())
		return
	}
	out := []fsEntry{}
	for _, e := range ents {
		name := e.Name()
		if !hidden && strings.HasPrefix(name, ".") {
			continue
		}
		full := filepath.Join(p, name)
		isDir := e.IsDir()
		if !isDir {
			if e.Type()&fs.ModeSymlink != 0 {
				if st, err := os.Stat(full); err == nil && st.IsDir() {
					isDir = true
				}
			}
		}
		if !isDir {
			if !files {
				continue
			}
			if audioOnly && !isAudioFile(name) {
				continue
			}
			if len(exts) > 0 && !exts[strings.ToLower(filepath.Ext(name))] {
				continue
			}
		}
		var size, mt int64
		if info, err := e.Info(); err == nil {
			size, mt = info.Size(), info.ModTime().Unix()
		}
		out = append(out, fsEntry{name, full, isDir, size, mt})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Dir != out[j].Dir {
			return out[i].Dir
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	parent := filepath.Dir(p)
	if parent == p {
		parent = ""
	}
	res["path"], res["parent"], res["entries"] = p, parent, out
	writeJSON(w, res)
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	if _, err = io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(dst)
		return err
	}
	return out.Close()
}

func uniqueName(dir, name string) string {
	p := filepath.Join(dir, name)
	if _, err := os.Stat(p); err != nil {
		return p
	}
	ext := filepath.Ext(name)
	base := strings.TrimSuffix(name, ext)
	for i := 2; ; i++ {
		p = filepath.Join(dir, fmt.Sprintf("%s (%d)%s", base, i, ext))
		if _, err := os.Stat(p); err != nil {
			return p
		}
	}
}

func (a *App) hFSOp(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Op    string   `json:"op"` // copy move delete rename mkdir
		Paths []string `json:"paths"`
		Dest  string   `json:"dest"`
		Name  string   `json:"name"`
	}
	if err := readBody(r, &req); err != nil {
		httpErr(w, 400, err.Error())
		return
	}
	errs := []string{}
	okN := 0
	switch req.Op {
	case "copy", "move":
		for _, p := range req.Paths {
			target := uniqueName(req.Dest, filepath.Base(p))
			var err error
			if req.Op == "copy" {
				err = copyFile(p, target)
			} else {
				if err = os.Rename(p, target); err != nil {
					if err = copyFile(p, target); err == nil {
						err = os.Remove(p)
					}
				}
			}
			if err != nil {
				errs = append(errs, filepath.Base(p)+": "+err.Error())
			} else {
				okN++
			}
		}
	case "delete":
		for _, p := range req.Paths {
			st, err := os.Stat(p)
			if err == nil && st.IsDir() {
				errs = append(errs, filepath.Base(p)+": is a folder")
				continue
			}
			if err = os.Remove(p); err != nil {
				errs = append(errs, filepath.Base(p)+": "+err.Error())
			} else {
				okN++
			}
		}
	case "rename":
		if len(req.Paths) != 1 || req.Name == "" || strings.ContainsAny(req.Name, "/\\") {
			httpErr(w, 400, "bad name")
			return
		}
		target := filepath.Join(filepath.Dir(req.Paths[0]), req.Name)
		if _, err := os.Stat(target); err == nil {
			httpErr(w, 409, "exists")
			return
		}
		if err := os.Rename(req.Paths[0], target); err != nil {
			errs = append(errs, err.Error())
		} else {
			okN++
		}
	case "mkdir":
		if err := os.MkdirAll(filepath.Join(req.Dest, req.Name), 0o755); err != nil {
			errs = append(errs, err.Error())
		} else {
			okN++
		}
	default:
		httpErr(w, 400, "bad op")
		return
	}
	writeJSON(w, map[string]any{"ok": okN, "errors": errs})
}

func (a *App) hReveal(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path string `json:"path"`
	}
	readBody(r, &req)
	if _, err := os.Stat(req.Path); err != nil {
		httpErr(w, 404, "not found")
		return
	}
	revealInFileManager(req.Path)
	writeJSON(w, map[string]any{"ok": true})
}

// Lyrics ---------------------------------------------------------------------------------------

func (a *App) hLyrics(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/api/lyrics/")
	t := a.lib.Get(id)
	if t == nil {
		httpErr(w, 404, "not found")
		return
	}
	d := ReadDetails(t.Path)
	type lf struct {
		Path string `json:"path"`
		Name string `json:"name"`
		Text string `json:"text"`
	}
	files := []lf{}
	dir := filepath.Dir(t.Path)
	base := strings.TrimSuffix(filepath.Base(t.Path), filepath.Ext(t.Path))
	cands := []string{base + ".lrc", base + ".LRC", base + ".txt"}
	if t.Artist != "" {
		cands = append(cands, t.Artist+" - "+t.Title+".lrc")
	}
	seen := map[string]bool{}
	for _, c := range cands {
		p := filepath.Join(dir, c)
		if seen[strings.ToLower(p)] {
			continue
		}
		seen[strings.ToLower(p)] = true
		if b, err := os.ReadFile(p); err == nil && len(b) < 2<<20 {
			files = append(files, lf{p, c, decodeTextFile(b)})
		}
	}
	writeJSON(w, map[string]any{"embedded": d.Lyrics, "synced": d.SyncedLyrics, "files": files, "dir": dir, "base": base})
}

func decodeTextFile(b []byte) string {
	if len(b) >= 2 && b[0] == 0xFF && b[1] == 0xFE {
		return utf16ToStringLE(b[2:])
	}
	if len(b) >= 3 && b[0] == 0xEF && b[1] == 0xBB && b[2] == 0xBF {
		b = b[3:]
	}
	return latin1ToString(b)
}

func (a *App) hLyricsSave(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path string `json:"path"`
		Text string `json:"text"`
	}
	readBody(r, &req)
	ext := strings.ToLower(filepath.Ext(req.Path))
	if ext != ".lrc" && ext != ".txt" {
		httpErr(w, 400, "bad extension")
		return
	}
	if err := os.WriteFile(req.Path, []byte(req.Text), 0o644); err != nil {
		httpErr(w, 500, err.Error())
		return
	}
	writeJSON(w, map[string]any{"ok": true})
}

// Notes (bookmarks) ----------------------------------------------------------------------------

func (a *App) hNotes(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/api/notes/")
	dir := filepath.Join(a.dataDir, "notes")
	if id == "" { // list
		ents, _ := os.ReadDir(dir)
		out := []string{}
		for _, e := range ents {
			if strings.HasSuffix(e.Name(), ".txt") {
				if st, err := e.Info(); err == nil && st.Size() > 0 {
					out = append(out, strings.TrimSuffix(e.Name(), ".txt"))
				}
			}
		}
		writeJSON(w, map[string]any{"ids": out})
		return
	}
	if !kvNameOK(id) {
		httpErr(w, 400, "bad id")
		return
	}
	p := filepath.Join(dir, id+".txt")
	switch r.Method {
	case http.MethodGet:
		b, _ := os.ReadFile(p)
		writeJSON(w, map[string]any{"text": string(b), "path": p})
	case http.MethodPut, http.MethodPost:
		var req struct {
			Text string `json:"text"`
		}
		readBody(r, &req)
		if strings.TrimSpace(req.Text) == "" {
			os.Remove(p)
		} else if err := atomicWrite(p, []byte(req.Text)); err != nil {
			httpErr(w, 500, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	}
}

// Generic save / read --------------------------------------------------------------------------

func (a *App) hSave(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	if p == "" || !filepath.IsAbs(p) {
		httpErr(w, 400, "bad path")
		return
	}
	if r.URL.Query().Get("overwrite") != "1" {
		if _, err := os.Stat(p); err == nil {
			p = uniqueName(filepath.Dir(p), filepath.Base(p))
		}
	}
	if _, err := os.Stat(filepath.Dir(p)); err != nil {
		httpErr(w, 400, "folder does not exist")
		return
	}
	b, err := io.ReadAll(io.LimitReader(r.Body, 1<<30))
	if err != nil {
		httpErr(w, 400, err.Error())
		return
	}
	if err := os.WriteFile(p, b, 0o644); err != nil {
		httpErr(w, 500, err.Error())
		return
	}
	// refresh library if audio
	if isAudioFile(p) {
		a.lib.Refresh(p)
	}
	writeJSON(w, map[string]any{"ok": true, "path": p})
}

// hUpload stores a dropped file in a temp dir and returns it as an ad-hoc track.
func (a *App) hUpload(w http.ResponseWriter, r *http.Request) {
	name := filepath.Base(r.URL.Query().Get("name"))
	if name == "" || name == "." || !isAudioFile(name) {
		httpErr(w, 400, "unsupported file")
		return
	}
	dir := filepath.Join(a.dataDir, "cache", "drops")
	os.MkdirAll(dir, 0o755)
	p := uniqueName(dir, name)
	f, err := os.Create(p)
	if err != nil {
		httpErr(w, 500, err.Error())
		return
	}
	_, err = io.Copy(f, io.LimitReader(r.Body, 2<<30))
	f.Close()
	if err != nil {
		httpErr(w, 500, err.Error())
		return
	}
	t := a.lib.AddAdhoc(p)
	if t == nil {
		httpErr(w, 415, "unreadable")
		return
	}
	writeJSON(w, map[string]any{"track": t})
}

func (a *App) hReadText(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	st, err := os.Stat(p)
	if err != nil || st.IsDir() || st.Size() > 8<<20 {
		httpErr(w, 404, "not readable")
		return
	}
	b, _ := os.ReadFile(p)
	writeJSON(w, map[string]any{"text": decodeTextFile(b)})
}

// Playlists files ------------------------------------------------------------------------------

func isPlaylistFile(p string) bool {
	switch strings.ToLower(filepath.Ext(p)) {
	case ".m3u", ".m3u8", ".pls":
		return true
	}
	return false
}

func (a *App) readPlaylistFile(p string) []*Track {
	b, err := os.ReadFile(p)
	if err != nil {
		return nil
	}
	text := string(b)
	if !utf8Valid(b) {
		text = latin1ToString(b)
	}
	text = strings.TrimPrefix(text, "\ufeff")
	dir := filepath.Dir(p)
	var out []*Track
	for _, ln := range strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n") {
		ln = strings.TrimSpace(ln)
		if ln == "" || strings.HasPrefix(ln, "#") || strings.HasPrefix(ln, "[") {
			continue
		}
		if strings.HasPrefix(strings.ToLower(ln), "file") && strings.Contains(ln, "=") {
			ln = ln[strings.Index(ln, "=")+1:]
		} else if strings.Contains(ln, "=") && strings.HasPrefix(strings.ToLower(ln), "title") {
			continue
		}
		ln = strings.TrimPrefix(ln, "file:///")
		ln = filepath.FromSlash(ln)
		if !filepath.IsAbs(ln) {
			ln = filepath.Join(dir, ln)
		}
		if t := a.lib.AddAdhoc(filepath.Clean(ln)); t != nil {
			out = append(out, t)
		}
	}
	return out
}

func (a *App) hM3U(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	if !isPlaylistFile(p) {
		httpErr(w, 400, "not a playlist file")
		return
	}
	writeJSON(w, map[string]any{"tracks": a.readPlaylistFile(p), "name": strings.TrimSuffix(filepath.Base(p), filepath.Ext(p))})
}

func (a *App) hM3UExport(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path     string   `json:"path"`
		IDs      []string `json:"ids"`
		Relative bool     `json:"relative"`
	}
	readBody(r, &req)
	if !filepath.IsAbs(req.Path) {
		httpErr(w, 400, "bad path")
		return
	}
	var sb strings.Builder
	sb.WriteString("#EXTM3U\n")
	dir := filepath.Dir(req.Path)
	for _, id := range req.IDs {
		t := a.lib.Get(id)
		if t == nil {
			continue
		}
		fmt.Fprintf(&sb, "#EXTINF:%d,%s - %s\n", int(t.Duration), t.Artist, t.Title)
		p := t.Path
		if req.Relative {
			if rel, err := filepath.Rel(dir, p); err == nil {
				p = rel
			}
		}
		sb.WriteString(p + "\n")
	}
	if err := os.WriteFile(req.Path, []byte(sb.String()), 0o644); err != nil {
		httpErr(w, 500, err.Error())
		return
	}
	writeJSON(w, map[string]any{"ok": true})
}

// Backup ---------------------------------------------------------------------------------------

func (a *App) hBackupCreate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path string `json:"path"`
	}
	readBody(r, &req)
	if req.Path == "" || !filepath.IsAbs(req.Path) {
		httpErr(w, 400, "bad path")
		return
	}
	if err := a.createBackup(req.Path); err != nil {
		httpErr(w, 500, err.Error())
		return
	}
	writeJSON(w, map[string]any{"ok": true, "path": req.Path})
}

func (a *App) createBackup(path string) error {
	os.MkdirAll(filepath.Dir(path), 0o755)
	tmp := path + ".tmp"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	zw := zip.NewWriter(f)
	add := func(zname, file string) {
		b, err := os.ReadFile(file)
		if err != nil {
			return
		}
		w, _ := zw.Create(zname)
		w.Write(b)
	}
	a.kvMu.Lock()
	ents, _ := os.ReadDir(filepath.Join(a.dataDir, "kv"))
	for _, e := range ents {
		if e.Name() == "remote.json" { // holds the phone-pairing key: never goes into a backup
			continue
		}
		add("kv/"+e.Name(), filepath.Join(a.dataDir, "kv", e.Name()))
	}
	a.kvMu.Unlock()
	nents, _ := os.ReadDir(filepath.Join(a.dataDir, "notes"))
	for _, e := range nents {
		add("notes/"+e.Name(), filepath.Join(a.dataDir, "notes", e.Name()))
	}
	mw, _ := zw.Create("backup.json")
	json.NewEncoder(mw).Encode(map[string]any{"app": "Tonada", "version": appVersion, "created": time.Now().Unix()})
	if err := zw.Close(); err != nil {
		f.Close()
		return err
	}
	f.Close()
	return os.Rename(tmp, path)
}

func (a *App) hBackupInspect(w http.ResponseWriter, r *http.Request) {
	zr, err := zip.OpenReader(r.URL.Query().Get("path"))
	if err != nil {
		httpErr(w, 400, "not a valid backup")
		return
	}
	defer zr.Close()
	parts := []string{}
	notes := 0
	valid := false
	for _, f := range zr.File {
		switch {
		case f.Name == "backup.json":
			valid = true
		case strings.HasPrefix(f.Name, "kv/") && strings.HasSuffix(f.Name, ".json"):
			parts = append(parts, strings.TrimSuffix(strings.TrimPrefix(f.Name, "kv/"), ".json"))
		case strings.HasPrefix(f.Name, "notes/"):
			notes++
		}
	}
	if !valid {
		httpErr(w, 400, "not a valid backup")
		return
	}
	writeJSON(w, map[string]any{"parts": parts, "notes": notes})
}

func (a *App) hBackupRestore(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path  string   `json:"path"`
		Parts []string `json:"parts"`
		Notes bool     `json:"notes"`
	}
	readBody(r, &req)
	zr, err := zip.OpenReader(req.Path)
	if err != nil {
		httpErr(w, 400, "not a valid backup")
		return
	}
	defer zr.Close()
	want := map[string]bool{}
	for _, p := range req.Parts {
		want[p] = true
	}
	n := 0
	a.kvMu.Lock()
	defer a.kvMu.Unlock()
	for _, f := range zr.File {
		var dst string
		switch {
		case strings.HasPrefix(f.Name, "kv/") && strings.HasSuffix(f.Name, ".json"):
			name := strings.TrimSuffix(strings.TrimPrefix(f.Name, "kv/"), ".json")
			if !want[name] || !kvNameOK(name) || name == "remote" {
				continue
			}
			dst = filepath.Join(a.dataDir, "kv", name+".json")
		case strings.HasPrefix(f.Name, "notes/") && req.Notes:
			name := strings.TrimSuffix(strings.TrimPrefix(f.Name, "notes/"), ".txt")
			if !kvNameOK(name) {
				continue
			}
			dst = filepath.Join(a.dataDir, "notes", name+".txt")
		default:
			continue
		}
		rc, err := f.Open()
		if err != nil {
			continue
		}
		b, _ := io.ReadAll(io.LimitReader(rc, 256<<20))
		rc.Close()
		if atomicWrite(dst, b) == nil {
			n++
		}
	}
	writeJSON(w, map[string]any{"ok": true, "restored": n})
}

// Audio cutter (ffmpeg) ------------------------------------------------------------------------

func (a *App) hCut(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID    string  `json:"id"`
		Start float64 `json:"start"`
		End   float64 `json:"end"`
		Out   string  `json:"out"`
	}
	readBody(r, &req)
	ff := ffmpegPath()
	t := a.lib.Get(req.ID)
	if ff == "" || t == nil || !filepath.IsAbs(req.Out) {
		httpErr(w, 400, "ffmpeg not available")
		return
	}
	out := req.Out
	if _, err := os.Stat(out); err == nil {
		out = uniqueName(filepath.Dir(out), filepath.Base(out))
	}
	args := []string{"-y", "-hide_banner", "-loglevel", "error", "-ss", fmt.Sprintf("%.3f", req.Start), "-to", fmt.Sprintf("%.3f", req.End), "-i", t.Path, "-vn", "-map_metadata", "0", out}
	cmd := exec.Command(ff, args...)
	hideWindow(cmd)
	if b, err := cmd.CombinedOutput(); err != nil {
		httpErr(w, 500, strings.TrimSpace(string(b)))
		return
	}
	a.lib.AddAdhoc(out)
	writeJSON(w, map[string]any{"ok": true, "path": out})
}

// ---------------------------------------------------------------------------------------------

func (a *App) watchdog() {
	tk := time.NewTicker(2 * time.Second)
	defer tk.Stop()
	for {
		select {
		case <-a.quit:
			return
		case <-tk.C:
			if a.embedded || a.nativeShell.Load() {
				continue // the native window's own process says when we are done (runNativeShell)
			}
			a.pingMu.Lock()
			why := ""
			// The page said goodbye (window closed) and did not come back (a reload pings right away).
			if !a.byeAt.IsZero() && time.Since(a.byeAt) > 10*time.Second {
				why = "window closed"
			}
			// Missing heartbeats only count when we are not sure the window is still there:
			// background windows get throttled / frozen by the browser and must not kill the server.
			if why == "" && a.pinged && !a.browserUp.Load() && time.Since(a.lastPing) > 10*time.Minute {
				why = "no heartbeat for 10 min"
			}
			a.pingMu.Unlock()
			if why != "" {
				logf("quit: %s", why)
				a.Quit()
				return
			}
		}
	}
}

var errNoFFmpeg = errors.New("This format needs ffmpeg (place ffmpeg.exe next to Tonada.exe)")

// hFile serves a local image file (used to pick album art). Images only, size-limited.
func (a *App) hFile(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	if p == "" || !filepath.IsAbs(p) {
		httpErr(w, 400, "bad path")
		return
	}
	switch strings.ToLower(filepath.Ext(p)) {
	case ".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp":
	default:
		httpErr(w, 403, "images only")
		return
	}
	st, err := os.Stat(p)
	if err != nil || st.IsDir() || st.Size() > 25<<20 {
		httpErr(w, 404, "not found")
		return
	}
	f, err := os.Open(p)
	if err != nil {
		httpErr(w, 404, "not found")
		return
	}
	defer f.Close()
	head := make([]byte, 16)
	n, _ := f.Read(head)
	mt := sniffMIME(head[:n])
	if !strings.HasPrefix(mt, "image/") {
		httpErr(w, 403, "not an image")
		return
	}
	f.Seek(0, 0)
	w.Header().Set("Content-Type", mt)
	w.Header().Set("Cache-Control", "no-store")
	io.Copy(w, f)
}

// hUninstall launches the uninstaller wizard (which offers to delete all user data too).
func (a *App) hUninstall(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpErr(w, 405, "POST only")
		return
	}
	if err := launchUninstaller(); err != nil {
		httpErr(w, 404, "uninstaller not found (Tonada was not installed with the installer)")
		return
	}
	writeJSON(w, map[string]any{"ok": true})
}

// hBackupPart returns one JSON part (e.g. "playlists") of a backup, so the UI can restore selectively.
func (a *App) hBackupPart(w http.ResponseWriter, r *http.Request) {
	name := r.URL.Query().Get("name")
	for _, c := range name {
		if c < 'a' || c > 'z' {
			httpErr(w, 400, "bad name")
			return
		}
	}
	zr, err := zip.OpenReader(r.URL.Query().Get("path"))
	if err != nil {
		httpErr(w, 400, "not a valid backup")
		return
	}
	defer zr.Close()
	for _, f := range zr.File {
		if f.Name == "kv/"+name+".json" {
			rc, err := f.Open()
			if err != nil {
				httpErr(w, 500, err.Error())
				return
			}
			defer rc.Close()
			w.Header().Set("Content-Type", "application/json")
			io.Copy(w, io.LimitReader(rc, 64<<20))
			return
		}
	}
	httpErr(w, 404, "part not found")
}

// staticETags hashes every embedded web file once at start-up.
func staticETags(fsys fs.FS) map[string]string {
	m := map[string]string{}
	fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if b, e := fs.ReadFile(fsys, p); e == nil {
			h := sha1.Sum(b)
			m["/"+p] = `"` + hex.EncodeToString(h[:8]) + `"`
		}
		return nil
	})
	return m
}

// hFingerprint returns a cheap hash of the folder structure under the scan roots (sub-folders, audio file names and
// folder modification times). The page compares it from time to time and rescans when it changes (new / removed /
// renamed songs), so the library follows the disk without the user pressing anything.
func (a *App) hFingerprint(w http.ResponseWriter, r *http.Request) {
	var o struct {
		Roots       []string `json:"roots"`
		Excluded    []string `json:"excluded"`
		SkipDot     bool     `json:"skipDot"`
		SkipNomedia bool     `json:"skipNomedia"`
	}
	readBody(r, &o)
	if a.lib.Status().Running {
		writeJSON(w, map[string]any{"fp": "", "busy": true})
		return
	}
	writeJSON(w, map[string]any{"fp": folderFingerprint(o.Roots, o.Excluded, o.SkipDot, o.SkipNomedia)})
}

func fingerprintFor(a *App, roots []string) string { return folderFingerprint(roots, nil, true, true) }

func folderFingerprint(roots, excluded []string, skipDot, skipNomedia bool) string {
	h := fnv.New64a()
	deadline := time.Now().Add(10 * time.Second)
	n := 0
	var walk func(dir string, depth int)
	walk = func(dir string, depth int) {
		if depth > 24 || time.Now().After(deadline) {
			return
		}
		for _, ex := range excluded {
			if ex != "" && strings.EqualFold(filepath.Clean(ex), dir) {
				return
			}
		}
		ents, err := os.ReadDir(dir)
		if err != nil {
			return
		}
		if skipNomedia {
			for _, e := range ents {
				if e.Name() == ".nomedia" {
					return
				}
			}
		}
		if st, err := os.Stat(dir); err == nil {
			fmt.Fprintf(h, "D%s|%d\n", dir, st.ModTime().UnixNano())
		}
		for _, e := range ents {
			name := e.Name()
			if skipDot && strings.HasPrefix(name, ".") {
				continue
			}
			full := filepath.Join(dir, name)
			if e.IsDir() {
				walk(full, depth+1)
			} else if isAudioFile(name) {
				n++
				fmt.Fprintf(h, "F%s\n", name)
			}
		}
	}
	for _, root := range roots {
		walk(filepath.Clean(root), 0)
	}
	return fmt.Sprintf("%x:%d", h.Sum64(), n)
}

// androidVolumes lists internal storage plus every SD card / USB drive. Android does not let apps rely on listing
// /storage (it is empty or denied on recent versions), so the sources are combined: the list the app writes from
// StorageManager (<data>/volumes.json), the mount table, and a plain listing of /storage.
func androidVolumes() []fsEntry {
	var out []fsEntry
	seen := map[string]bool{}
	add := func(name, p string) {
		p = filepath.Clean(p)
		if p == "" || p == "." || seen[p] {
			return
		}
		seen[p] = true
		out = append(out, fsEntry{Name: name, Path: p, Dir: true})
	}
	add("Almacenamiento interno", "/storage/emulated/0")
	if d := os.Getenv("TONADA_DATA"); d != "" {
		if b, err := os.ReadFile(filepath.Join(d, "volumes.json")); err == nil {
			var vs []struct{ Name, Path string }
			if json.Unmarshal(b, &vs) == nil {
				for _, v := range vs {
					if strings.HasPrefix(v.Path, "/") && !strings.HasPrefix(v.Path, "/storage/emulated") && !strings.HasPrefix(v.Path, "/storage/self") {
						name := v.Name
						if name == "" {
							name = "Tarjeta SD (" + filepath.Base(v.Path) + ")"
						}
						add(name, v.Path)
					}
				}
			}
		}
	}
	label := func(base string) string { return "Tarjeta SD / USB (" + base + ")" }
	if b, err := os.ReadFile("/proc/mounts"); err == nil {
		for _, ln := range strings.Split(string(b), "\n") {
			f := strings.Fields(ln)
			if len(f) < 2 {
				continue
			}
			mp := strings.ReplaceAll(f[1], "\\040", " ")
			switch {
			case strings.HasPrefix(mp, "/storage/") && strings.Count(mp, "/") == 2:
				base := filepath.Base(mp)
				if base != "emulated" && base != "self" {
					add(label(base), mp)
				}
			case strings.HasPrefix(mp, "/mnt/media_rw/") && strings.Count(mp, "/") == 3:
				base := filepath.Base(mp)
				if st, err := os.Stat("/storage/" + base); err == nil && st.IsDir() {
					add(label(base), "/storage/"+base)
				}
			}
		}
	}
	if ents, err := os.ReadDir("/storage"); err == nil {
		for _, e := range ents {
			if n := e.Name(); n != "emulated" && n != "self" && len(n) > 2 {
				add(label(n), "/storage/"+n)
			}
		}
	}
	return out
}
