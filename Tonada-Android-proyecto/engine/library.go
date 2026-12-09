package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha1"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"image"
	"image/draw"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type Track struct {
	ID       string   `json:"id"`
	Path     string   `json:"p"`
	Title    string   `json:"t"`
	Artist   string   `json:"ar,omitempty"`
	Album    string   `json:"al,omitempty"`
	AlbumArt string   `json:"aa,omitempty"`
	Genre    string   `json:"g,omitempty"`
	Composer string   `json:"c,omitempty"`
	Year     int      `json:"y,omitempty"`
	TrackNo  int      `json:"tn,omitempty"`
	DiscNo   int      `json:"dn,omitempty"`
	Duration float64  `json:"d"`
	Bitrate  int      `json:"br,omitempty"`
	Rate     int      `json:"sr,omitempty"`
	Channels int      `json:"ch,omitempty"`
	Bits     int      `json:"bd,omitempty"`
	Format   string   `json:"f,omitempty"`
	MTime    int64    `json:"mt"`
	Size     int64    `json:"sz"`
	Added    int64    `json:"ad"`
	Art      int      `json:"art,omitempty"` // 1 embedded
	Lyrics   bool     `json:"ly,omitempty"`
	Tg       *float64 `json:"tg,omitempty"`
	Tp       *float64 `json:"tp,omitempty"`
	Ag       *float64 `json:"ag,omitempty"`
	Ap       *float64 `json:"ap,omitempty"`
	Editable bool     `json:"ed,omitempty"`
}

func trackID(path string) string {
	h := sha1.Sum([]byte(strings.ToLower(filepath.Clean(path))))
	return hex.EncodeToString(h[:6])
}

func trackFromMeta(path string, st os.FileInfo, m *Meta) *Track {
	return &Track{
		ID: trackID(path), Path: path, Title: m.Title, Artist: m.Artist, Album: m.Album, AlbumArt: m.AlbumArtist,
		Genre: m.Genre, Composer: m.Composer, Year: m.Year, TrackNo: m.Track, DiscNo: m.Disc, Duration: m.Duration,
		Bitrate: m.Bitrate, Rate: m.SampleRate, Channels: m.Channels, Bits: m.Bits, Format: m.Format,
		MTime: st.ModTime().Unix(), Size: st.Size(), Added: time.Now().Unix(), Lyrics: m.Lyrics,
		Tg: m.Tg, Tp: m.Tp, Ag: m.Ag, Ap: m.Ap, Editable: m.Editable, Art: b2i(m.Art),
	}
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

type ScanOpts struct {
	Roots       []string `json:"roots"`
	SkipNomedia bool     `json:"skipNomedia"`
	SkipDot     bool     `json:"skipDot"`
	Force       bool     `json:"force"`
}

type ScanStatus struct {
	Running    bool   `json:"running"`
	Found      int64  `json:"found"`
	Done       int64  `json:"done"`
	Finished   int64  `json:"finished"`
	Changed    int64  `json:"changed"`
	Current    string `json:"current"`
	Generation int64  `json:"gen"`
}

type Library struct {
	mu     sync.RWMutex
	tracks map[string]*Track // library tracks by id
	adhoc  map[string]*Track
	file   string
	gen    int64
	ver    atomic.Int64 // bumped on every change to the track set (cache key for /api/lib)

	saveMu sync.Mutex
	libMu  sync.Mutex
	libVer int64
	libGz  []byte

	scanMu sync.Mutex
	status ScanStatus
	found  atomic.Int64
	done   atomic.Int64
}

func NewLibrary(dataDir string) *Library {
	l := &Library{tracks: map[string]*Track{}, adhoc: map[string]*Track{}, file: filepath.Join(dataDir, "library.json.gz")}
	l.load()
	return l
}

func (l *Library) load() {
	f, err := os.Open(l.file)
	if err != nil {
		return
	}
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		return
	}
	var list []*Track
	if json.NewDecoder(zr).Decode(&list) != nil {
		return
	}
	for _, t := range list {
		l.tracks[t.ID] = t
	}
}

func (l *Library) save() {
	l.saveMu.Lock()
	defer l.saveMu.Unlock()
	l.mu.RLock()
	list := make([]*Track, 0, len(l.tracks))
	for _, t := range l.tracks {
		list = append(list, t)
	}
	l.mu.RUnlock()
	os.MkdirAll(filepath.Dir(l.file), 0o755)
	tmp := l.file + ".tmp"
	f, err := os.Create(tmp)
	if err != nil {
		return
	}
	zw, _ := gzip.NewWriterLevel(f, gzip.BestSpeed) // streamed: no second copy of the library in memory
	err = json.NewEncoder(zw).Encode(list)
	if e := zw.Close(); err == nil {
		err = e
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		os.Remove(tmp)
		return
	}
	os.Rename(tmp, l.file)
}

// LibGz returns the gzip-compressed /api/lib payload, rebuilt only when the library changed.
func (l *Library) LibGz() []byte {
	l.libMu.Lock()
	defer l.libMu.Unlock()
	v := l.ver.Load()
	status := l.Status()
	if l.libGz != nil && l.libVer == v && !status.Running {
		return l.libGz
	}
	var buf bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&buf, gzip.BestSpeed)
	json.NewEncoder(zw).Encode(map[string]any{"tracks": l.List(), "status": status})
	zw.Close()
	if !status.Running {
		l.libGz, l.libVer = buf.Bytes(), v
	}
	return buf.Bytes()
}

func (l *Library) Get(id string) *Track {
	l.mu.RLock()
	defer l.mu.RUnlock()
	if t, ok := l.tracks[id]; ok {
		return t
	}
	return l.adhoc[id]
}

func (l *Library) List() []*Track {
	l.mu.RLock()
	defer l.mu.RUnlock()
	out := make([]*Track, 0, len(l.tracks))
	for _, t := range l.tracks {
		out = append(out, t)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Path < out[j].Path })
	return out
}

func (l *Library) Status() ScanStatus {
	l.scanMu.Lock()
	defer l.scanMu.Unlock()
	s := l.status
	s.Found = l.found.Load()
	s.Done = l.done.Load()
	return s
}

func (l *Library) Refresh(path string) *Track {
	st, err := os.Stat(path)
	if err != nil {
		return nil
	}
	m, err := ReadMeta(path)
	if err != nil {
		return nil
	}
	t := trackFromMeta(path, st, m)
	l.mu.Lock()
	if old, ok := l.tracks[t.ID]; ok {
		t.Added = old.Added
		l.tracks[t.ID] = t
	} else if _, ok := l.adhoc[t.ID]; ok {
		l.adhoc[t.ID] = t
	} else {
		l.tracks[t.ID] = t
	}
	l.mu.Unlock()
	l.ver.Add(1)
	return t
}

func (l *Library) AddAdhoc(path string) *Track {
	id := trackID(path)
	if t := l.Get(id); t != nil {
		return t
	}
	st, err := os.Stat(path)
	if err != nil || st.IsDir() {
		return nil
	}
	m, err := ReadMeta(path)
	if err != nil {
		return nil
	}
	t := trackFromMeta(path, st, m)
	l.mu.Lock()
	l.adhoc[t.ID] = t
	l.mu.Unlock()
	return t
}

// Scan walks roots (blocking). Safe to call concurrently: a second call returns immediately.
func (l *Library) Scan(o ScanOpts) {
	l.scanMu.Lock()
	if l.status.Running {
		l.scanMu.Unlock()
		return
	}
	l.status = ScanStatus{Running: true, Generation: l.gen}
	l.scanMu.Unlock()
	l.found.Store(0)
	l.done.Store(0)

	type job struct {
		path string
		st   os.FileInfo
	}
	jobs := make(chan job, 256)
	var wg sync.WaitGroup
	var mu sync.Mutex
	seen := map[string]bool{}
	var changed atomic.Int64
	for i := 0; i < scanWorkers(); i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range jobs {
				id := trackID(j.path)
				l.mu.RLock()
				old := l.tracks[id]
				l.mu.RUnlock()
				if old != nil && !o.Force && old.MTime == j.st.ModTime().Unix() && old.Size == j.st.Size() {
					l.done.Add(1)
					continue
				}
				m, err := readMetaSafe(j.path)
				if err == nil {
					t := trackFromMeta(j.path, j.st, m)
					if old != nil {
						t.Added = old.Added
					}
					l.mu.Lock()
					l.tracks[id] = t
					delete(l.adhoc, id)
					l.mu.Unlock()
					l.ver.Add(1)
					changed.Add(1)
				}
				l.done.Add(1)
			}
		}()
	}
	for _, root := range o.Roots {
		root = filepath.Clean(root)
		filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.IsDir() {
				if p == root {
					return nil
				}
				name := d.Name()
				if o.SkipDot && strings.HasPrefix(name, ".") {
					return filepath.SkipDir
				}
				if o.SkipNomedia {
					if _, e := os.Stat(filepath.Join(p, ".nomedia")); e == nil {
						return filepath.SkipDir
					}
				}
				return nil
			}
			if !isAudioFile(d.Name()) {
				return nil
			}
			if o.SkipNomedia && p != "" {
				if _, e := os.Stat(filepath.Join(filepath.Dir(p), ".nomedia")); e == nil && filepath.Dir(p) == root {
					return nil
				}
			}
			st, e := d.Info()
			if e != nil {
				return nil
			}
			id := trackID(p)
			mu.Lock()
			dup := seen[id]
			seen[id] = true
			mu.Unlock()
			if dup {
				return nil
			}
			l.found.Add(1)
			jobs <- job{p, st}
			return nil
		})
	}
	close(jobs)
	wg.Wait()
	// drop tracks that vanished from scanned roots
	l.mu.Lock()
	for id, t := range l.tracks {
		if !seen[id] {
			delete(l.tracks, id)
			_ = t
		}
	}
	l.gen++
	l.mu.Unlock()
	l.ver.Add(1)
	l.save()
	releaseMemory()
	l.scanMu.Lock()
	l.status.Running = false
	l.status.Finished = time.Now().Unix()
	l.status.Changed = changed.Load()
	l.status.Generation = l.gen
	l.scanMu.Unlock()
}

// ---------------------------------------------------------------------------------------------
// artwork

var folderArtNames = []string{"cover", "folder", "front", "albumart", "album", "art", "artwork", "thumb"}
var imgExts = []string{".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif"}

func findFolderArt(dir string, extraNames []string, albumName string) string {
	names := append([]string{}, extraNames...)
	names = append(names, folderArtNames...)
	if albumName != "" {
		names = append(names, albumName)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return ""
	}
	lower := map[string]string{}
	for _, e := range entries {
		if !e.IsDir() {
			lower[strings.ToLower(e.Name())] = e.Name()
		}
	}
	for _, n := range names {
		n = strings.ToLower(strings.TrimSpace(n))
		if n == "" {
			continue
		}
		for _, x := range imgExts {
			if real, ok := lower[n+x]; ok {
				return filepath.Join(dir, real)
			}
		}
	}
	return ""
}

// ArtFor returns image bytes for the track: embedded first, then (optionally) folder art.
func ArtFor(t *Track, useFolder bool, names []string) (data []byte, mime string, ok bool) {
	if t.Art == 1 {
		d := ReadDetails(t.Path)
		if d.Pic != nil && len(d.Pic.Data) > 0 {
			mt := d.Pic.MIME
			if !strings.HasPrefix(mt, "image/") {
				mt = sniffMIME(d.Pic.Data)
			}
			return d.Pic.Data, mt, true
		}
	}
	if useFolder {
		if p := findFolderArt(filepath.Dir(t.Path), names, t.Album); p != "" {
			if b, err := os.ReadFile(p); err == nil {
				return b, sniffMIME(b), true
			}
		}
	}
	return nil, "", false
}

// Thumbnail downsizes to a square-ish bound (keeps aspect), returning JPEG bytes. ok=false if not decodable.
func Thumbnail(data []byte, size int) ([]byte, bool) {
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, false
	}
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	if w <= size && h <= size {
		return nil, false
	}
	nw, nh := size, size
	if w > h {
		nh = h * size / w
	} else {
		nw = w * size / h
	}
	if nw < 1 {
		nw = 1
	}
	if nh < 1 {
		nh = 1
	}
	dst := image.NewRGBA(image.Rect(0, 0, nw, nh))
	// box filter
	for y := 0; y < nh; y++ {
		y0 := b.Min.Y + y*h/nh
		y1 := b.Min.Y + (y+1)*h/nh
		if y1 <= y0 {
			y1 = y0 + 1
		}
		for x := 0; x < nw; x++ {
			x0 := b.Min.X + x*w/nw
			x1 := b.Min.X + (x+1)*w/nw
			if x1 <= x0 {
				x1 = x0 + 1
			}
			var r, g, bl, n uint32
			for yy := y0; yy < y1; yy += 1 + (y1-y0)/4 {
				for xx := x0; xx < x1; xx += 1 + (x1-x0)/4 {
					cr, cg, cb, _ := img.At(xx, yy).RGBA()
					r += cr >> 8
					g += cg >> 8
					bl += cb >> 8
					n++
				}
			}
			if n > 0 {
				dst.Pix[y*dst.Stride+x*4] = uint8(r / n)
				dst.Pix[y*dst.Stride+x*4+1] = uint8(g / n)
				dst.Pix[y*dst.Stride+x*4+2] = uint8(bl / n)
				dst.Pix[y*dst.Stride+x*4+3] = 255
			}
		}
	}
	var out bytes.Buffer
	flat := image.NewRGBA(dst.Bounds())
	draw.Draw(flat, flat.Bounds(), dst, image.Point{}, draw.Src)
	if jpeg.Encode(&out, flat, &jpeg.Options{Quality: 82}) != nil {
		return nil, false
	}
	return out.Bytes(), true
}

func decodeDataURL(s string) []byte {
	if i := strings.Index(s, ","); i >= 0 && strings.HasPrefix(s, "data:") {
		s = s[i+1:]
	}
	b, err := base64.StdEncoding.DecodeString(s)
	if err != nil {
		return nil
	}
	return b
}

func atomicWrite(path string, data []byte) error {
	os.MkdirAll(filepath.Dir(path), 0o755)
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
