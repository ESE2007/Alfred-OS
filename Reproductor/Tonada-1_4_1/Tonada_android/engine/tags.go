package main

// Tag / stream-info readers for the formats Tonada understands.
// Pure standard library. Each reader is tolerant: on malformed data it returns what it could parse.

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"io"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

type Meta struct {
	Title, Artist, Album, AlbumArtist, Genre, Composer, Comment string
	Year, Track, Disc                                           int
	Duration                                                    float64
	Bitrate, SampleRate, Channels, Bits                         int
	Format                                                      string
	Art                                                         bool // embedded picture present
	Lyrics                                                      bool // embedded lyrics present
	Tg, Tp, Ag, Ap                                              *float64
	Editable                                                    bool
}

var audioExts = map[string]bool{
	".mp3": true, ".mp2": true, ".flac": true, ".ogg": true, ".oga": true, ".opus": true, ".m4a": true, ".m4b": true,
	".mp4": true, ".aac": true, ".wav": true, ".aif": true, ".aiff": true, ".aifc": true, ".dsf": true, ".wma": true,
	".ape": true, ".wv": true, ".mpc": true, ".weba": true, ".mka": true, ".3gp": true, ".amr": true, ".tta": true,
}

func isAudioFile(name string) bool { return audioExts[strings.ToLower(filepath.Ext(name))] }

// ---------------------------------------------------------------------------------------------
// helpers

func parseGain(s string) *float64 {
	s = strings.TrimSpace(strings.ToLower(s))
	s = strings.TrimSuffix(s, "db")
	s = strings.TrimSpace(s)
	if s == "" {
		return nil
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
		return nil
	}
	return &f
}

func parseNum(s string) int { // "3/12" -> 3
	s = strings.TrimSpace(s)
	if i := strings.IndexAny(s, "/ "); i >= 0 {
		s = s[:i]
	}
	n, _ := strconv.Atoi(s)
	return n
}

func parseYear(s string) int {
	s = strings.TrimSpace(s)
	if len(s) >= 4 {
		n, err := strconv.Atoi(s[:4])
		if err == nil {
			return n
		}
	}
	return 0
}

func latin1ToString(b []byte) string {
	if utf8.Valid(b) {
		return string(b)
	}
	r := make([]rune, len(b))
	for i, c := range b {
		r[i] = rune(c)
	}
	return string(r)
}

func utf16ToString(b []byte, order binary.ByteOrder) string {
	n := len(b) / 2
	u := make([]uint16, n)
	for i := 0; i < n; i++ {
		u[i] = order.Uint16(b[i*2:])
	}
	return string(utf16.Decode(u))
}

func trimNulls(s string) string { return strings.Trim(s, "\x00 ") }

// decodeText decodes ID3 text with the given encoding byte (0 latin1,1 utf16 bom,2 utf16be,3 utf8).
func decodeText(enc byte, b []byte) string {
	switch enc {
	case 1:
		if len(b) >= 2 {
			if b[0] == 0xFF && b[1] == 0xFE {
				return trimNulls(utf16ToString(b[2:], binary.LittleEndian))
			}
			if b[0] == 0xFE && b[1] == 0xFF {
				return trimNulls(utf16ToString(b[2:], binary.BigEndian))
			}
		}
		return trimNulls(utf16ToString(b, binary.LittleEndian))
	case 2:
		return trimNulls(utf16ToString(b, binary.BigEndian))
	case 3:
		return trimNulls(string(b))
	default:
		return trimNulls(latin1ToString(b))
	}
}

// splitTerm splits at the first terminator appropriate to the encoding. returns before, after.
func splitTerm(enc byte, b []byte) ([]byte, []byte) {
	if enc == 1 || enc == 2 {
		for i := 0; i+1 < len(b); i += 2 {
			if b[i] == 0 && b[i+1] == 0 {
				return b[:i], b[i+2:]
			}
		}
		return b, nil
	}
	if i := bytes.IndexByte(b, 0); i >= 0 {
		return b[:i], b[i+1:]
	}
	return b, nil
}

// ---------------------------------------------------------------------------------------------
// ID3v2

type id3Frame struct {
	ID   string
	Data []byte
}

type id3Tag struct {
	Version byte
	Frames  []id3Frame
	Size    int64 // total bytes including 10-byte header (and footer)
}

func syncsafe(b []byte) int {
	return int(b[0]&0x7f)<<21 | int(b[1]&0x7f)<<14 | int(b[2]&0x7f)<<7 | int(b[3]&0x7f)
}

func unsync(b []byte) []byte {
	out := make([]byte, 0, len(b))
	for i := 0; i < len(b); i++ {
		out = append(out, b[i])
		if b[i] == 0xFF && i+1 < len(b) && b[i+1] == 0x00 {
			i++
		}
	}
	return out
}

var id3v22to24 = map[string]string{
	"TT2": "TIT2", "TP1": "TPE1", "TP2": "TPE2", "TAL": "TALB", "TCO": "TCON", "TCM": "TCOM", "TYE": "TYER", "TRK": "TRCK",
	"TPA": "TPOS", "ULT": "USLT", "SLT": "SYLT", "PIC": "APIC", "COM": "COMM", "TXX": "TXXX", "TLE": "TLEN", "TT1": "TIT1", "TT3": "TIT3",
}

func readID3v2(f io.ReaderAt) (*id3Tag, error) {
	var h [10]byte
	if _, err := f.ReadAt(h[:], 0); err != nil {
		return nil, err
	}
	if string(h[:3]) != "ID3" || h[3] < 2 || h[3] > 4 {
		return nil, errors.New("no id3v2")
	}
	size := syncsafe(h[6:10])
	body := make([]byte, size)
	if n, err := f.ReadAt(body, 10); err != nil && n < size {
		body = body[:n]
	}
	tag := &id3Tag{Version: h[3], Size: int64(size + 10)}
	if h[5]&0x10 != 0 {
		tag.Size += 10
	}
	if h[5]&0x80 != 0 && h[3] < 4 { // whole-tag unsynchronisation
		body = unsync(body)
	}
	pos := 0
	if h[5]&0x40 != 0 && len(body) >= 4 { // extended header
		if h[3] == 4 {
			pos = syncsafe(body[0:4])
		} else {
			pos = int(binary.BigEndian.Uint32(body[0:4])) + 4
		}
		if pos > len(body) {
			pos = len(body)
		}
	}
	for {
		if h[3] == 2 {
			if pos+6 > len(body) || body[pos] == 0 {
				break
			}
			id := string(body[pos : pos+3])
			sz := int(body[pos+3])<<16 | int(body[pos+4])<<8 | int(body[pos+5])
			pos += 6
			if sz < 0 || pos+sz > len(body) {
				break
			}
			if m, ok := id3v22to24[id]; ok {
				id = m
			}
			tag.Frames = append(tag.Frames, id3Frame{id, body[pos : pos+sz]})
			pos += sz
			continue
		}
		if pos+10 > len(body) || body[pos] == 0 {
			break
		}
		id := string(body[pos : pos+4])
		var sz int
		if h[3] == 4 {
			sz = syncsafe(body[pos+4 : pos+8])
		} else {
			sz = int(binary.BigEndian.Uint32(body[pos+4 : pos+8]))
		}
		flags := body[pos+8 : pos+10]
		pos += 10
		if sz < 0 || pos+sz > len(body) {
			break
		}
		data := body[pos : pos+sz]
		pos += sz
		if h[3] == 4 {
			if flags[1]&0x0C != 0 { // compressed / encrypted: skip
				continue
			}
			if flags[1]&0x02 != 0 { // per-frame unsync
				data = unsync(data)
			}
			if flags[1]&0x01 != 0 && len(data) >= 4 { // data length indicator
				data = data[4:]
			}
		} else {
			if flags[1]&0xC0 != 0 { // compressed / encrypted
				continue
			}
		}
		tag.Frames = append(tag.Frames, id3Frame{id, append([]byte(nil), data...)})
	}
	return tag, nil
}

func id3Text(fr id3Frame) string {
	if len(fr.Data) < 1 {
		return ""
	}
	enc := fr.Data[0]
	parts := splitMulti(enc, fr.Data[1:])
	return strings.Join(parts, "; ")
}

func splitMulti(enc byte, b []byte) []string {
	var out []string
	for len(b) > 0 {
		cur, rest := splitTerm(enc, b)
		s := decodeText(enc, cur)
		if s != "" {
			out = append(out, s)
		}
		b = rest
	}
	return out
}

func id3UserText(fr id3Frame) (desc, val string) {
	if len(fr.Data) < 2 {
		return
	}
	enc := fr.Data[0]
	d, rest := splitTerm(enc, fr.Data[1:])
	return decodeText(enc, d), decodeText(enc, rest)
}

// id3Lyrics returns the USLT text.
func id3Lyrics(fr id3Frame) string {
	if len(fr.Data) < 5 {
		return ""
	}
	enc := fr.Data[0]
	_, rest := splitTerm(enc, fr.Data[4:])
	if enc == 1 || enc == 2 {
		s := decodeText(enc, rest)
		return s
	}
	return strings.Trim(string(latinOrUTF8(enc, rest)), "\x00")
}

func latinOrUTF8(enc byte, b []byte) string {
	if enc == 3 {
		return string(b)
	}
	return latin1ToString(b)
}

// id3Sylt converts a SYLT frame to LRC text.
func id3Sylt(fr id3Frame) string {
	d := fr.Data
	if len(d) < 6 {
		return ""
	}
	enc := d[0]
	tsFmt := d[4]
	_, rest := splitTerm(enc, d[6:])
	var sb strings.Builder
	for len(rest) > 0 {
		txt, after := splitTerm(enc, rest)
		if len(after) < 4 {
			break
		}
		ts := binary.BigEndian.Uint32(after[:4])
		rest = after[4:]
		if tsFmt != 2 {
			continue
		}
		text := strings.TrimRight(strings.TrimLeft(decodeText(enc, txt), "\n"), "\n")
		sb.WriteString(formatLRCTime(float64(ts)/1000) + text + "\n")
	}
	return sb.String()
}

func formatLRCTime(sec float64) string {
	if sec < 0 {
		sec = 0
	}
	cs := int(math.Round(sec * 100))
	m := cs / 6000
	s := (cs / 100) % 60
	c := cs % 100
	return "[" + pad2(m) + ":" + pad2(s) + "." + pad2(c) + "]"
}

func pad2(n int) string {
	if n < 10 {
		return "0" + strconv.Itoa(n)
	}
	return strconv.Itoa(n)
}

func applyID3Frames(m *Meta, tag *id3Tag) {
	for _, fr := range tag.Frames {
		switch fr.ID {
		case "TIT2":
			m.Title = id3Text(fr)
		case "TPE1":
			m.Artist = id3Text(fr)
		case "TALB":
			m.Album = id3Text(fr)
		case "TPE2":
			m.AlbumArtist = id3Text(fr)
		case "TCON":
			g := id3Text(fr)
			m.Genre = cleanGenre(g)
		case "TCOM":
			m.Composer = id3Text(fr)
		case "TYER", "TDRC", "TDRL":
			if m.Year == 0 {
				m.Year = parseYear(id3Text(fr))
			}
		case "TRCK":
			m.Track = parseNum(id3Text(fr))
		case "TPOS":
			m.Disc = parseNum(id3Text(fr))
		case "COMM":
			if len(fr.Data) > 4 && m.Comment == "" {
				enc := fr.Data[0]
				d, rest := splitTerm(enc, fr.Data[4:])
				if len(d) == 0 || strings.ToLower(decodeText(enc, d)) != "iTunNORM" {
					m.Comment = decodeText(enc, rest)
				}
			}
		case "USLT", "SYLT":
			m.Lyrics = true
		case "APIC":
			m.Art = true
		case "TLEN":
			if ms, err := strconv.Atoi(id3Text(fr)); err == nil && m.Duration == 0 {
				m.Duration = float64(ms) / 1000
			}
		case "TXXX":
			d, v := id3UserText(fr)
			applyReplayGainKey(m, d, v)
		}
	}
}

func cleanGenre(g string) string {
	g = strings.TrimSpace(g)
	// "(17)" / "(17)Rock" / "17"
	if strings.HasPrefix(g, "(") {
		if i := strings.Index(g, ")"); i > 0 {
			idx := g[1:i]
			rest := strings.TrimSpace(g[i+1:])
			if rest != "" {
				return rest
			}
			if n, err := strconv.Atoi(idx); err == nil {
				if s := genreByIndex(n); s != "" {
					return s
				}
			}
			return idx
		}
	}
	if n, err := strconv.Atoi(g); err == nil {
		if s := genreByIndex(n); s != "" {
			return s
		}
	}
	return g
}

func applyReplayGainKey(m *Meta, key, val string) {
	switch strings.ToLower(strings.TrimSpace(key)) {
	case "replaygain_track_gain":
		m.Tg = parseGain(val)
	case "replaygain_track_peak":
		m.Tp = parseGain(val)
	case "replaygain_album_gain":
		m.Ag = parseGain(val)
	case "replaygain_album_peak":
		m.Ap = parseGain(val)
	}
}

func readID3v1(f io.ReaderAt, size int64, m *Meta) bool {
	if size < 128 {
		return false
	}
	var b [128]byte
	if _, err := f.ReadAt(b[:], size-128); err != nil || string(b[:3]) != "TAG" {
		return false
	}
	str := func(x []byte) string { return trimNulls(latin1ToString(bytes.TrimRight(x, "\x00 "))) }
	if m.Title == "" {
		m.Title = str(b[3:33])
	}
	if m.Artist == "" {
		m.Artist = str(b[33:63])
	}
	if m.Album == "" {
		m.Album = str(b[63:93])
	}
	if m.Year == 0 {
		m.Year = parseYear(str(b[93:97]))
	}
	if b[125] == 0 && b[126] != 0 && m.Track == 0 {
		m.Track = int(b[126])
	}
	if m.Genre == "" {
		m.Genre = genreByIndex(int(b[127]))
	}
	return true
}

// ---------------------------------------------------------------------------------------------
// MP3 stream info

var mpegBitrates = map[string][]int{
	"1-1": {0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448},
	"1-2": {0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384},
	"1-3": {0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320},
	"2-1": {0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256},
	"2-2": {0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160},
	"2-3": {0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160},
}

type mpegHeader struct {
	version, layer         int
	bitrate, sampleRate    int
	channels, samplesFrame int
	frameSize              int
	padding                int
}

func parseMPEGHeader(h []byte) (mpegHeader, bool) {
	var r mpegHeader
	if len(h) < 4 || h[0] != 0xFF || h[1]&0xE0 != 0xE0 {
		return r, false
	}
	vb := (h[1] >> 3) & 3
	lb := (h[1] >> 1) & 3
	if vb == 1 || lb == 0 {
		return r, false
	}
	switch vb {
	case 3:
		r.version = 1
	case 2:
		r.version = 2
	case 0:
		r.version = 25
	}
	r.layer = 4 - int(lb)
	bi := int(h[2] >> 4)
	si := int((h[2] >> 2) & 3)
	if bi == 0 || bi == 15 || si == 3 {
		return r, false
	}
	vk := r.version
	if vk == 25 {
		vk = 2
	}
	r.bitrate = mpegBitrates[strconv.Itoa(vk)+"-"+strconv.Itoa(r.layer)][bi]
	rates := []int{44100, 48000, 32000}
	r.sampleRate = rates[si]
	if r.version == 2 {
		r.sampleRate /= 2
	} else if r.version == 25 {
		r.sampleRate /= 4
	}
	r.padding = int((h[2] >> 1) & 1)
	if (h[3]>>6)&3 == 3 {
		r.channels = 1
	} else {
		r.channels = 2
	}
	switch r.layer {
	case 1:
		r.samplesFrame = 384
		r.frameSize = (12*r.bitrate*1000/r.sampleRate + r.padding) * 4
	case 2:
		r.samplesFrame = 1152
		r.frameSize = 144*r.bitrate*1000/r.sampleRate + r.padding
	default:
		if r.version == 1 {
			r.samplesFrame = 1152
			r.frameSize = 144*r.bitrate*1000/r.sampleRate + r.padding
		} else {
			r.samplesFrame = 576
			r.frameSize = 72*r.bitrate*1000/r.sampleRate + r.padding
		}
	}
	return r, r.frameSize > 4
}

func mp3Info(f io.ReaderAt, start, size int64, m *Meta) {
	buf := make([]byte, 64*1024)
	n, _ := f.ReadAt(buf, start)
	buf = buf[:n]
	// find the first valid frame (verify with the following header)
	for i := 0; i+4 < len(buf); i++ {
		if buf[i] != 0xFF || buf[i+1]&0xE0 != 0xE0 {
			continue
		}
		h, ok := parseMPEGHeader(buf[i:])
		if !ok {
			continue
		}
		next := i + h.frameSize
		if next+4 <= len(buf) {
			if _, ok2 := parseMPEGHeader(buf[next:]); !ok2 {
				continue
			}
		}
		audioBytes := size - start - int64(i)
		if audioBytes < 0 {
			audioBytes = 0
		}
		m.SampleRate = h.sampleRate
		m.Channels = h.channels
		m.Bits = 16
		// VBR headers
		var sideOff int
		if h.version == 1 {
			if h.channels == 1 {
				sideOff = 17
			} else {
				sideOff = 32
			}
		} else {
			if h.channels == 1 {
				sideOff = 9
			} else {
				sideOff = 17
			}
		}
		xo := i + 4 + sideOff
		if xo+12 <= len(buf) && (string(buf[xo:xo+4]) == "Xing" || string(buf[xo:xo+4]) == "Info") {
			flags := binary.BigEndian.Uint32(buf[xo+4:])
			if flags&1 != 0 {
				frames := binary.BigEndian.Uint32(buf[xo+8:])
				m.Duration = float64(frames) * float64(h.samplesFrame) / float64(h.sampleRate)
				if m.Duration > 0 {
					m.Bitrate = int(float64(audioBytes) * 8 / m.Duration / 1000)
				}
				return
			}
		}
		vo := i + 4 + 32
		if vo+18 <= len(buf) && string(buf[vo:vo+4]) == "VBRI" {
			frames := binary.BigEndian.Uint32(buf[vo+14:])
			m.Duration = float64(frames) * float64(h.samplesFrame) / float64(h.sampleRate)
			if m.Duration > 0 {
				m.Bitrate = int(float64(audioBytes) * 8 / m.Duration / 1000)
			}
			return
		}
		m.Bitrate = h.bitrate
		if h.bitrate > 0 {
			m.Duration = float64(audioBytes) * 8 / float64(h.bitrate*1000)
		}
		return
	}
}

// ---------------------------------------------------------------------------------------------
// APEv2

func readAPEv2(f io.ReaderAt, size int64, m *Meta) {
	for _, off := range []int64{size - 32, size - 160} {
		if off < 0 {
			continue
		}
		var ft [32]byte
		if _, err := f.ReadAt(ft[:], off); err != nil || string(ft[:8]) != "APETAGEX" {
			continue
		}
		tsize := int64(binary.LittleEndian.Uint32(ft[12:]))
		count := int(binary.LittleEndian.Uint32(ft[16:]))
		if tsize < 32 || tsize > off+32 || tsize > 8<<20 {
			continue
		}
		buf := make([]byte, tsize-32)
		if _, err := f.ReadAt(buf, off+32-tsize); err != nil {
			continue
		}
		pos := 0
		for i := 0; i < count && pos+8 < len(buf); i++ {
			vs := int(binary.LittleEndian.Uint32(buf[pos:]))
			fl := binary.LittleEndian.Uint32(buf[pos+4:])
			pos += 8
			e := bytes.IndexByte(buf[pos:], 0)
			if e < 0 {
				break
			}
			key := strings.ToLower(string(buf[pos : pos+e]))
			pos += e + 1
			if vs < 0 || pos+vs > len(buf) {
				break
			}
			val := buf[pos : pos+vs]
			pos += vs
			if (fl>>1)&3 != 0 { // binary item
				if strings.HasPrefix(key, "cover art") {
					m.Art = true
				}
				continue
			}
			s := strings.ReplaceAll(strings.TrimRight(string(val), "\x00"), "\x00", "; ")
			switch key {
			case "title":
				m.Title = s
			case "artist":
				m.Artist = s
			case "album":
				m.Album = s
			case "album artist", "albumartist":
				m.AlbumArtist = s
			case "genre":
				m.Genre = s
			case "composer":
				m.Composer = s
			case "year":
				m.Year = parseYear(s)
			case "track":
				m.Track = parseNum(s)
			case "disc", "discnumber":
				m.Disc = parseNum(s)
			case "comment":
				m.Comment = s
			case "lyrics", "unsyncedlyrics":
				m.Lyrics = s != ""
			default:
				applyReplayGainKey(m, key, s)
			}
		}
		return
	}
}

// ---------------------------------------------------------------------------------------------
// Vorbis comments (FLAC / Ogg)

type vcomment struct {
	Vendor string
	Items  [][2]string
}

func parseVorbisComment(b []byte) (vc vcomment) {
	if len(b) < 4 {
		return
	}
	vl := int(binary.LittleEndian.Uint32(b))
	if 4+vl > len(b) {
		return
	}
	vc.Vendor = string(b[4 : 4+vl])
	p := 4 + vl
	if p+4 > len(b) {
		return
	}
	n := int(binary.LittleEndian.Uint32(b[p:]))
	p += 4
	for i := 0; i < n && p+4 <= len(b); i++ {
		l := int(binary.LittleEndian.Uint32(b[p:]))
		p += 4
		if l < 0 || p+l > len(b) {
			break
		}
		s := string(b[p : p+l])
		p += l
		if k := strings.IndexByte(s, '='); k > 0 {
			vc.Items = append(vc.Items, [2]string{strings.ToUpper(s[:k]), s[k+1:]})
		}
	}
	return
}

func (vc vcomment) apply(m *Meta) {
	join := func(old, v string) string {
		if old == "" {
			return v
		}
		return old + "; " + v
	}
	for _, it := range vc.Items {
		k, v := it[0], it[1]
		switch k {
		case "TITLE":
			m.Title = join(m.Title, v)
		case "ARTIST":
			m.Artist = join(m.Artist, v)
		case "ALBUM":
			m.Album = join(m.Album, v)
		case "ALBUMARTIST", "ALBUM ARTIST":
			m.AlbumArtist = join(m.AlbumArtist, v)
		case "GENRE":
			m.Genre = join(m.Genre, v)
		case "COMPOSER":
			m.Composer = join(m.Composer, v)
		case "DATE", "YEAR":
			if m.Year == 0 {
				m.Year = parseYear(v)
			}
		case "TRACKNUMBER":
			m.Track = parseNum(v)
		case "DISCNUMBER":
			m.Disc = parseNum(v)
		case "COMMENT", "DESCRIPTION":
			if m.Comment == "" {
				m.Comment = v
			}
		case "LYRICS", "UNSYNCEDLYRICS", "SYNCEDLYRICS":
			m.Lyrics = true
		case "METADATA_BLOCK_PICTURE":
			m.Art = true
		default:
			if strings.HasPrefix(k, "REPLAYGAIN_") {
				applyReplayGainKey(m, k, v)
			}
		}
	}
}

func (vc vcomment) get(key string) string {
	for _, it := range vc.Items {
		if it[0] == key {
			return it[1]
		}
	}
	return ""
}

// ---------------------------------------------------------------------------------------------
// FLAC

type flacBlock struct {
	Type byte
	Data []byte
}

func readFLACBlocks(f io.ReaderAt, start int64) (blocks []flacBlock, audioStart int64, err error) {
	var sig [4]byte
	if _, err = f.ReadAt(sig[:], start); err != nil || string(sig[:]) != "fLaC" {
		return nil, 0, errors.New("not flac")
	}
	pos := start + 4
	for {
		var h [4]byte
		if _, err = f.ReadAt(h[:], pos); err != nil {
			return blocks, pos, err
		}
		last := h[0]&0x80 != 0
		typ := h[0] & 0x7f
		l := int64(h[1])<<16 | int64(h[2])<<8 | int64(h[3])
		pos += 4
		if l > 64<<20 {
			return blocks, pos, errors.New("block too large")
		}
		data := make([]byte, l)
		if _, err = f.ReadAt(data, pos); err != nil {
			return blocks, pos, err
		}
		pos += l
		blocks = append(blocks, flacBlock{typ, data})
		if last {
			return blocks, pos, nil
		}
	}
}

func readFLAC(f io.ReaderAt, size int64, m *Meta) {
	// FLAC may be preceded by an ID3v2 tag
	var start int64
	if t, err := readID3v2(f); err == nil {
		start = t.Size
		applyID3Frames(m, t)
	}
	blocks, _, _ := readFLACBlocks(f, start)
	m.Format = "FLAC"
	for _, b := range blocks {
		switch b.Type {
		case 0:
			if len(b.Data) >= 18 {
				v := binary.BigEndian.Uint64(b.Data[10:18])
				m.SampleRate = int(v >> 44)
				m.Channels = int((v>>41)&7) + 1
				m.Bits = int((v>>36)&31) + 1
				total := v & 0xFFFFFFFFF
				if m.SampleRate > 0 && total > 0 {
					m.Duration = float64(total) / float64(m.SampleRate)
				}
			}
		case 4:
			parseVorbisComment(b.Data).apply(m)
		case 6:
			m.Art = true
		}
	}
	if m.Duration > 0 {
		m.Bitrate = int(float64(size) * 8 / m.Duration / 1000)
	}
}

// ---------------------------------------------------------------------------------------------
// Ogg (Vorbis / Opus)

type oggPage struct {
	Granule int64
	Seq     uint32
	Header  byte
	Packets [][]byte
	Cont    bool // last packet continues on next page
	Size    int
}

func readOggPage(f io.ReaderAt, off int64) (*oggPage, error) {
	var h [27]byte
	if _, err := f.ReadAt(h[:], off); err != nil {
		return nil, err
	}
	if string(h[:4]) != "OggS" {
		return nil, errors.New("no OggS")
	}
	ns := int(h[26])
	seg := make([]byte, ns)
	if _, err := f.ReadAt(seg, off+27); err != nil {
		return nil, err
	}
	total := 0
	for _, s := range seg {
		total += int(s)
	}
	body := make([]byte, total)
	if _, err := f.ReadAt(body, off+27+int64(ns)); err != nil {
		return nil, err
	}
	p := &oggPage{Granule: int64(binary.LittleEndian.Uint64(h[6:14])), Seq: binary.LittleEndian.Uint32(h[18:22]), Header: h[5], Size: 27 + ns + total}
	pos := 0
	var cur []byte
	for i, s := range seg {
		cur = append(cur, body[pos:pos+int(s)]...)
		pos += int(s)
		if s < 255 {
			p.Packets = append(p.Packets, cur)
			cur = nil
		} else if i == len(seg)-1 {
			p.Cont = true
			p.Packets = append(p.Packets, cur)
		}
	}
	return p, nil
}

// oggHeaders returns the first n logical packets (continuing across pages), and the offset after the page containing the nth packet's end.
func oggHeaders(f io.ReaderAt, n int) (pk [][]byte, endOff int64, pages int) {
	var off int64
	var carry []byte
	for len(pk) < n {
		p, err := readOggPage(f, off)
		if err != nil {
			return
		}
		pages++
		off += int64(p.Size)
		for i, d := range p.Packets {
			carry = append(carry, d...)
			if i == len(p.Packets)-1 && p.Cont {
				break
			}
			pk = append(pk, carry)
			carry = nil
			if len(pk) >= n {
				break
			}
		}
	}
	return pk, off, pages
}

func readOgg(f io.ReaderAt, size int64, m *Meta) {
	pk, _, _ := oggHeaders(f, 2)
	if len(pk) < 2 {
		return
	}
	rate := 0
	opus := false
	if bytes.HasPrefix(pk[0], []byte("OpusHead")) && len(pk[0]) >= 19 {
		opus = true
		m.Format = "Opus"
		m.Channels = int(pk[0][9])
		m.SampleRate = 48000
		rate = 48000
		parseVorbisComment(pk[1][min(8, len(pk[1])):]).apply(m)
	} else if len(pk[0]) >= 30 && pk[0][0] == 1 && string(pk[0][1:7]) == "vorbis" {
		m.Format = "Vorbis"
		m.Channels = int(pk[0][11])
		rate = int(binary.LittleEndian.Uint32(pk[0][12:]))
		m.SampleRate = rate
		m.Bitrate = int(binary.LittleEndian.Uint32(pk[0][20:])) / 1000
		if len(pk[1]) > 7 {
			parseVorbisComment(pk[1][7:]).apply(m)
		}
	} else {
		return
	}
	// duration from last page granule
	tail := int64(128 * 1024)
	if tail > size {
		tail = size
	}
	buf := make([]byte, tail)
	n, _ := f.ReadAt(buf, size-tail)
	buf = buf[:n]
	last := int64(-1)
	for i := len(buf) - 27; i >= 0; i-- {
		if buf[i] == 'O' && string(buf[i:i+4]) == "OggS" {
			last = int64(binary.LittleEndian.Uint64(buf[i+6 : i+14]))
			break
		}
	}
	if last > 0 && rate > 0 {
		g := float64(last)
		if opus {
			pre := 0
			if len(pk[0]) >= 12 {
				pre = int(binary.LittleEndian.Uint16(pk[0][10:]))
			}
			g -= float64(pre)
		}
		m.Duration = g / float64(rate)
		if m.Duration > 0 {
			m.Bitrate = int(float64(size) * 8 / m.Duration / 1000)
		}
	}
}

// ---------------------------------------------------------------------------------------------
// MP4 / M4A

type mp4Atom struct {
	Type      string
	Off, Size int64 // Off = start of atom header
	HdrLen    int64
}

func mp4Children(f io.ReaderAt, start, end int64) []mp4Atom {
	var out []mp4Atom
	pos := start
	for pos+8 <= end {
		var h [16]byte
		n, _ := f.ReadAt(h[:], pos)
		if n < 8 {
			break
		}
		sz := int64(binary.BigEndian.Uint32(h[:4]))
		typ := string(h[4:8])
		hl := int64(8)
		if sz == 1 && n >= 16 {
			sz = int64(binary.BigEndian.Uint64(h[8:16]))
			hl = 16
		} else if sz == 0 {
			sz = end - pos
		}
		if sz < hl || pos+sz > end {
			if pos+sz > end && sz >= hl {
				sz = end - pos
			} else {
				break
			}
		}
		out = append(out, mp4Atom{typ, pos, sz, hl})
		pos += sz
	}
	return out
}

func mp4Find(f io.ReaderAt, start, end int64, typ string) (mp4Atom, bool) {
	for _, a := range mp4Children(f, start, end) {
		if a.Type == typ {
			return a, true
		}
	}
	return mp4Atom{}, false
}

func mp4Path(f io.ReaderAt, start, end int64, path ...string) (mp4Atom, bool) {
	var cur mp4Atom
	for i, p := range path {
		a, ok := mp4Find(f, start, end, p)
		if !ok {
			return a, false
		}
		cur = a
		start, end = a.Off+a.HdrLen, a.Off+a.Size
		if p == "meta" {
			start += 4
		}
		_ = i
	}
	return cur, true
}

func readMP4(f io.ReaderAt, size int64, m *Meta) {
	m.Format = "M4A"
	moov, ok := mp4Find(f, 0, size, "moov")
	if !ok {
		return
	}
	ms, me := moov.Off+moov.HdrLen, moov.Off+moov.Size
	if mv, ok := mp4Find(f, ms, me, "mvhd"); ok {
		b := make([]byte, 32)
		f.ReadAt(b, mv.Off+mv.HdrLen)
		var ts, dur uint64
		if b[0] == 1 {
			ts = uint64(binary.BigEndian.Uint32(b[20:]))
			dur = binary.BigEndian.Uint64(b[24:])
		} else {
			ts = uint64(binary.BigEndian.Uint32(b[12:]))
			dur = uint64(binary.BigEndian.Uint32(b[16:]))
		}
		if ts > 0 {
			m.Duration = float64(dur) / float64(ts)
		}
	}
	// audio track sample entry
	for _, tr := range mp4Children(f, ms, me) {
		if tr.Type != "trak" {
			continue
		}
		if stsd, ok := mp4Path(f, tr.Off+tr.HdrLen, tr.Off+tr.Size, "mdia", "minf", "stbl", "stsd"); ok {
			b := make([]byte, 48)
			f.ReadAt(b, stsd.Off+stsd.HdrLen)
			if len(b) >= 44 {
				e := b[8:]
				codec := string(e[4:8])
				if codec == "alac" {
					m.Format = "ALAC"
				} else if codec == "mp4a" {
					m.Format = "AAC"
				} else {
					continue
				}
				m.Channels = int(binary.BigEndian.Uint16(e[24:]))
				m.Bits = int(binary.BigEndian.Uint16(e[26:]))
				m.SampleRate = int(binary.BigEndian.Uint32(e[32:]) >> 16)
				break
			}
		}
	}
	if m.Duration > 0 {
		m.Bitrate = int(float64(size) * 8 / m.Duration / 1000)
	}
	// metadata
	ilst, ok := mp4Path(f, ms, me, "udta", "meta", "ilst")
	if !ok {
		return
	}
	for _, it := range mp4Children(f, ilst.Off+ilst.HdrLen, ilst.Off+ilst.Size) {
		ib, ie := it.Off+it.HdrLen, it.Off+it.Size
		if it.Type == "----" {
			var name, mean string
			var val []byte
			for _, c := range mp4Children(f, ib, ie) {
				b := make([]byte, c.Size-c.HdrLen)
				f.ReadAt(b, c.Off+c.HdrLen)
				switch c.Type {
				case "name":
					if len(b) > 4 {
						name = string(b[4:])
					}
				case "mean":
					if len(b) > 4 {
						mean = string(b[4:])
					}
				case "data":
					if len(b) > 8 {
						val = b[8:]
					}
				}
			}
			_ = mean
			applyReplayGainKey(m, name, string(val))
			continue
		}
		d, ok := mp4Find(f, ib, ie, "data")
		if !ok || d.Size < d.HdrLen+8 {
			continue
		}
		b := make([]byte, min64(d.Size-d.HdrLen, 4<<20))
		f.ReadAt(b, d.Off+d.HdrLen)
		flags := binary.BigEndian.Uint32(b[:4]) & 0xFFFFFF
		pl := b[8:]
		txt := func() string { return trimNulls(string(pl)) }
		switch it.Type {
		case "\xa9nam":
			m.Title = txt()
		case "\xa9ART":
			m.Artist = txt()
		case "\xa9alb":
			m.Album = txt()
		case "aART":
			m.AlbumArtist = txt()
		case "\xa9gen":
			m.Genre = txt()
		case "gnre":
			if len(pl) >= 2 {
				m.Genre = genreByIndex(int(binary.BigEndian.Uint16(pl)) - 1)
			}
		case "\xa9wrt":
			m.Composer = txt()
		case "\xa9day":
			m.Year = parseYear(txt())
		case "\xa9cmt":
			m.Comment = txt()
		case "\xa9lyr":
			m.Lyrics = txt() != ""
		case "trkn":
			if len(pl) >= 4 {
				m.Track = int(binary.BigEndian.Uint16(pl[2:]))
			}
		case "disk":
			if len(pl) >= 4 {
				m.Disc = int(binary.BigEndian.Uint16(pl[2:]))
			}
		case "covr":
			_ = flags
			m.Art = true
		}
	}
}

func min64(a, b int64) int64 {
	if a < b {
		return a
	}
	return b
}

// ---------------------------------------------------------------------------------------------
// WAV / AIFF / DSF

func readWAV(f io.ReaderAt, size int64, m *Meta) {
	m.Format = "WAV"
	var h [12]byte
	f.ReadAt(h[:], 0)
	if string(h[:4]) != "RIFF" && string(h[:4]) != "RF64" {
		return
	}
	pos := int64(12)
	var byteRate int
	var dataSize int64
	for pos+8 <= size {
		var ch [8]byte
		if _, err := f.ReadAt(ch[:], pos); err != nil {
			break
		}
		id := string(ch[:4])
		sz := int64(binary.LittleEndian.Uint32(ch[4:]))
		body := pos + 8
		switch id {
		case "fmt ":
			b := make([]byte, min64(sz, 40))
			f.ReadAt(b, body)
			if len(b) >= 16 {
				m.Channels = int(binary.LittleEndian.Uint16(b[2:]))
				m.SampleRate = int(binary.LittleEndian.Uint32(b[4:]))
				byteRate = int(binary.LittleEndian.Uint32(b[8:]))
				m.Bits = int(binary.LittleEndian.Uint16(b[14:]))
			}
		case "data":
			dataSize = sz
			if sz == 0xFFFFFFFF || body+sz > size {
				dataSize = size - body
			}
		case "LIST":
			b := make([]byte, min64(sz, 1<<20))
			f.ReadAt(b, body)
			if len(b) > 4 && string(b[:4]) == "INFO" {
				p := 4
				for p+8 <= len(b) {
					k := string(b[p : p+4])
					l := int(binary.LittleEndian.Uint32(b[p+4:]))
					p += 8
					if p+l > len(b) {
						break
					}
					v := trimNulls(latin1ToString(b[p : p+l]))
					p += l + l&1
					switch k {
					case "INAM":
						m.Title = v
					case "IART":
						m.Artist = v
					case "IPRD":
						m.Album = v
					case "IGNR":
						m.Genre = v
					case "ICRD":
						m.Year = parseYear(v)
					case "ITRK":
						m.Track = parseNum(v)
					case "ICMT":
						m.Comment = v
					case "IENG", "ICOP":
					}
				}
			}
		case "id3 ", "ID3 ":
			b := make([]byte, min64(sz, 8<<20))
			f.ReadAt(b, body)
			if t, err := readID3v2(bytes.NewReader(b)); err == nil {
				applyID3Frames(m, t)
			}
		}
		pos = body + sz + sz&1
	}
	if byteRate > 0 && dataSize > 0 {
		m.Duration = float64(dataSize) / float64(byteRate)
		m.Bitrate = byteRate * 8 / 1000
	}
}

func ext80(b []byte) float64 {
	exp := int(binary.BigEndian.Uint16(b[:2]) & 0x7FFF)
	mant := binary.BigEndian.Uint64(b[2:10])
	if exp == 0 && mant == 0 {
		return 0
	}
	return math.Ldexp(float64(mant), exp-16383-63)
}

func readAIFF(f io.ReaderAt, size int64, m *Meta) {
	m.Format = "AIFF"
	pos := int64(12)
	for pos+8 <= size {
		var ch [8]byte
		if _, err := f.ReadAt(ch[:], pos); err != nil {
			break
		}
		id := string(ch[:4])
		sz := int64(binary.BigEndian.Uint32(ch[4:]))
		body := pos + 8
		switch id {
		case "COMM":
			b := make([]byte, 18)
			f.ReadAt(b, body)
			m.Channels = int(binary.BigEndian.Uint16(b[:2]))
			frames := binary.BigEndian.Uint32(b[2:])
			m.Bits = int(binary.BigEndian.Uint16(b[6:]))
			sr := ext80(b[8:18])
			m.SampleRate = int(sr)
			if sr > 0 {
				m.Duration = float64(frames) / sr
				m.Bitrate = int(sr * float64(m.Bits*m.Channels) / 1000)
			}
		case "NAME":
			b := make([]byte, min64(sz, 4096))
			f.ReadAt(b, body)
			m.Title = trimNulls(latin1ToString(b))
		case "AUTH":
			b := make([]byte, min64(sz, 4096))
			f.ReadAt(b, body)
			m.Artist = trimNulls(latin1ToString(b))
		case "ID3 ", "id3 ":
			b := make([]byte, min64(sz, 8<<20))
			f.ReadAt(b, body)
			if t, err := readID3v2(bytes.NewReader(b)); err == nil {
				applyID3Frames(m, t)
			}
		}
		pos = body + sz + sz&1
	}
}

func readDSF(f io.ReaderAt, size int64, m *Meta) {
	m.Format = "DSF"
	var h [92]byte
	f.ReadAt(h[:], 0)
	if string(h[:4]) != "DSD " || string(h[28:32]) != "fmt " {
		return
	}
	meta := int64(binary.LittleEndian.Uint64(h[20:]))
	m.Channels = int(binary.LittleEndian.Uint32(h[52:]))
	rate := int(binary.LittleEndian.Uint32(h[56:]))
	m.Bits = 1
	m.SampleRate = rate
	samples := int64(binary.LittleEndian.Uint64(h[64:]))
	if rate > 0 {
		m.Duration = float64(samples) / float64(rate)
		m.Bitrate = rate * m.Channels / 1000
	}
	if meta > 0 && meta < size {
		b := make([]byte, min64(size-meta, 8<<20))
		f.ReadAt(b, meta)
		if t, err := readID3v2(bytes.NewReader(b)); err == nil {
			applyID3Frames(m, t)
		}
	}
}

// ---------------------------------------------------------------------------------------------
// ASF / WMA

var (
	asfHeader  = []byte{0x30, 0x26, 0xB2, 0x75, 0x8E, 0x66, 0xCF, 0x11, 0xA6, 0xD9, 0x00, 0xAA, 0x00, 0x62, 0xCE, 0x6C}
	asfContent = []byte{0x33, 0x26, 0xB2, 0x75, 0x8E, 0x66, 0xCF, 0x11, 0xA6, 0xD9, 0x00, 0xAA, 0x00, 0x62, 0xCE, 0x6C}
	asfExt     = []byte{0x40, 0xA4, 0xD0, 0xD2, 0x07, 0xE3, 0xD2, 0x11, 0x97, 0xF0, 0x00, 0xA0, 0xC9, 0x5E, 0xA8, 0x50}
	asfFileP   = []byte{0xA1, 0xDC, 0xAB, 0x8C, 0x47, 0xA9, 0xCF, 0x11, 0x8E, 0xE4, 0x00, 0xC0, 0x0C, 0x20, 0x53, 0x65}
	asfStream  = []byte{0x91, 0x07, 0xDC, 0xB7, 0xB7, 0xA9, 0xCF, 0x11, 0x8E, 0xE6, 0x00, 0xC0, 0x0C, 0x20, 0x53, 0x65}
)

func readASF(f io.ReaderAt, size int64, m *Meta) {
	m.Format = "WMA"
	var h [30]byte
	if _, err := f.ReadAt(h[:], 0); err != nil || !bytes.Equal(h[:16], asfHeader) {
		return
	}
	hsize := int64(binary.LittleEndian.Uint64(h[16:]))
	if hsize > 16<<20 || hsize < 30 {
		return
	}
	buf := make([]byte, hsize-30)
	f.ReadAt(buf, 30)
	str := func(b []byte) string { return trimNulls(utf16ToString(b, binary.LittleEndian)) }
	pos := 0
	for pos+24 <= len(buf) {
		guid := buf[pos : pos+16]
		osz := int(binary.LittleEndian.Uint64(buf[pos+16:]))
		if osz < 24 || pos+osz > len(buf) {
			break
		}
		body := buf[pos+24 : pos+osz]
		switch {
		case bytes.Equal(guid, asfContent) && len(body) >= 10:
			tl := int(binary.LittleEndian.Uint16(body[0:]))
			al := int(binary.LittleEndian.Uint16(body[2:]))
			cl := int(binary.LittleEndian.Uint16(body[4:]))
			dl := int(binary.LittleEndian.Uint16(body[6:]))
			rl := int(binary.LittleEndian.Uint16(body[8:]))
			p := 10
			if p+tl+al+cl+dl+rl <= len(body) {
				m.Title = str(body[p : p+tl])
				m.Artist = str(body[p+tl : p+tl+al])
				m.Comment = str(body[p+tl+al+cl : p+tl+al+cl+dl])
			}
		case bytes.Equal(guid, asfExt) && len(body) >= 2:
			n := int(binary.LittleEndian.Uint16(body))
			p := 2
			for i := 0; i < n && p+2 <= len(body); i++ {
				nl := int(binary.LittleEndian.Uint16(body[p:]))
				p += 2
				if p+nl+4 > len(body) {
					break
				}
				name := str(body[p : p+nl])
				p += nl
				vt := binary.LittleEndian.Uint16(body[p:])
				vl := int(binary.LittleEndian.Uint16(body[p+2:]))
				p += 4
				if p+vl > len(body) {
					break
				}
				val := body[p : p+vl]
				p += vl
				var s string
				switch vt {
				case 0:
					s = str(val)
				case 3:
					if len(val) >= 4 {
						s = strconv.Itoa(int(binary.LittleEndian.Uint32(val)))
					}
				case 5:
					if len(val) >= 2 {
						s = strconv.Itoa(int(binary.LittleEndian.Uint16(val)))
					}
				default:
					continue
				}
				switch name {
				case "WM/AlbumTitle":
					m.Album = s
				case "WM/AlbumArtist":
					m.AlbumArtist = s
				case "WM/Genre":
					m.Genre = s
				case "WM/Year":
					m.Year = parseYear(s)
				case "WM/TrackNumber", "WM/Track":
					if m.Track == 0 {
						m.Track = parseNum(s)
					}
				case "WM/PartOfSet":
					m.Disc = parseNum(s)
				case "WM/Composer":
					m.Composer = s
				case "WM/Lyrics":
					m.Lyrics = s != ""
				case "WM/Picture":
					m.Art = true
				}
			}
		case bytes.Equal(guid, asfFileP) && len(body) >= 80:
			play := binary.LittleEndian.Uint64(body[40:])
			preroll := binary.LittleEndian.Uint64(body[56:])
			d := float64(play)/1e7 - float64(preroll)/1000
			if d > 0 {
				m.Duration = d
			}
		case bytes.Equal(guid, asfStream) && len(body) >= 54:
			tdl := int(binary.LittleEndian.Uint32(body[32:]))
			if tdl >= 16 && 54+16 <= len(body) {
				ts := body[54:]
				m.Channels = int(binary.LittleEndian.Uint16(ts[2:]))
				m.SampleRate = int(binary.LittleEndian.Uint32(ts[4:]))
				m.Bitrate = int(binary.LittleEndian.Uint32(ts[8:])) * 8 / 1000
				m.Bits = int(binary.LittleEndian.Uint16(ts[14:]))
			}
		}
		pos += osz
	}
}

// ---------------------------------------------------------------------------------------------
// Monkey's Audio

func readAPE(f io.ReaderAt, size int64, m *Meta) {
	m.Format = "APE"
	var h [76]byte
	f.ReadAt(h[:], 0)
	if string(h[:4]) != "MAC " {
		return
	}
	ver := int(binary.LittleEndian.Uint16(h[4:]))
	var blocksPer, finalBlocks, totalFrames uint32
	var rate uint32
	if ver >= 3980 {
		desc := int(binary.LittleEndian.Uint32(h[8:]))
		var hd [24]byte
		f.ReadAt(hd[:], int64(desc))
		blocksPer = binary.LittleEndian.Uint32(hd[4:])
		finalBlocks = binary.LittleEndian.Uint32(hd[8:])
		totalFrames = binary.LittleEndian.Uint32(hd[12:])
		m.Bits = int(binary.LittleEndian.Uint16(hd[16:]))
		m.Channels = int(binary.LittleEndian.Uint16(hd[18:]))
		rate = binary.LittleEndian.Uint32(hd[20:])
	} else {
		comp := int(binary.LittleEndian.Uint16(h[6:]))
		m.Channels = int(binary.LittleEndian.Uint16(h[10:]))
		rate = binary.LittleEndian.Uint32(h[12:])
		totalFrames = binary.LittleEndian.Uint32(h[24:])
		finalBlocks = binary.LittleEndian.Uint32(h[28:])
		switch {
		case ver >= 3950:
			blocksPer = 73728 * 4
		case ver >= 3900 || (ver >= 3800 && comp == 4000):
			blocksPer = 73728
		default:
			blocksPer = 9216
		}
		m.Bits = 16
	}
	m.SampleRate = int(rate)
	if rate > 0 && totalFrames > 0 {
		m.Duration = (float64(totalFrames-1)*float64(blocksPer) + float64(finalBlocks)) / float64(rate)
		m.Bitrate = int(float64(size) * 8 / m.Duration / 1000)
	}
	readAPEv2(f, size, m)
}

// ---------------------------------------------------------------------------------------------
// raw ADTS AAC (no tags): scan frames

func readADTS(f io.ReaderAt, size int64, m *Meta) {
	m.Format = "AAC"
	if t, err := readID3v2(f); err == nil {
		applyID3Frames(m, t)
	}
	rates := []int{96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350}
	data := make([]byte, size)
	n, _ := f.ReadAt(data, 0)
	data = data[:n]
	frames := 0
	rate := 0
	for i := 0; i+7 < len(data); {
		if data[i] == 0xFF && data[i+1]&0xF6 == 0xF0 {
			l := int(data[i+3]&3)<<11 | int(data[i+4])<<3 | int(data[i+5]>>5)
			if l < 7 {
				i++
				continue
			}
			si := int(data[i+2]>>2) & 15
			if si < len(rates) && rate == 0 {
				rate = rates[si]
				m.Channels = int(data[i+2]&1)<<2 | int(data[i+3]>>6)
			}
			frames++
			i += l
		} else {
			i++
		}
	}
	m.SampleRate = rate
	if rate > 0 && frames > 0 {
		m.Duration = float64(frames) * 1024 / float64(rate)
		m.Bitrate = int(float64(size) * 8 / m.Duration / 1000)
	}
}

// ---------------------------------------------------------------------------------------------
// top-level

func titleFromFile(path string) string {
	b := filepath.Base(path)
	return strings.TrimSuffix(b, filepath.Ext(b))
}

func ReadMeta(path string) (*Meta, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	size := st.Size()
	m := &Meta{}
	ext := strings.ToLower(filepath.Ext(path))
	switch ext {
	case ".mp3", ".mp2":
		m.Format = "MP3"
		var start int64
		if t, err := readID3v2(f); err == nil {
			start = t.Size
			applyID3Frames(m, t)
		}
		mp3Info(f, start, size, m)
		readID3v1(f, size, m)
		readAPEv2(f, size, m)
		m.Editable = true
	case ".flac":
		readFLAC(f, size, m)
		m.Editable = true
	case ".ogg", ".oga", ".opus", ".weba":
		m.Format = "Ogg"
		readOgg(f, size, m)
	case ".m4a", ".m4b", ".mp4", ".3gp":
		readMP4(f, size, m)
		m.Editable = true
	case ".aac":
		readADTS(f, size, m)
	case ".wav":
		readWAV(f, size, m)
	case ".aif", ".aiff", ".aifc":
		readAIFF(f, size, m)
	case ".dsf":
		readDSF(f, size, m)
	case ".wma":
		readASF(f, size, m)
	case ".ape":
		readAPE(f, size, m)
	default:
		m.Format = strings.ToUpper(strings.TrimPrefix(ext, "."))
		readAPEv2(f, size, m)
		if t, err := readID3v2(f); err == nil {
			applyID3Frames(m, t)
		}
	}
	if m.Title == "" {
		m.Title = titleFromFile(path)
	}
	return m, nil
}

// ---------------------------------------------------------------------------------------------
// Rich details (tag editor / lyrics / artwork)

type Picture struct {
	MIME string
	Data []byte
}

type Details struct {
	Lyrics       string // unsynchronised
	SyncedLyrics string // LRC text
	Comment      string
	Pic          *Picture
}

func parseFLACPicture(b []byte) *Picture {
	if len(b) < 32 {
		return nil
	}
	p := 4
	ml := int(binary.BigEndian.Uint32(b[p:]))
	p += 4
	if p+ml+4 > len(b) {
		return nil
	}
	mime := string(b[p : p+ml])
	p += ml
	dl := int(binary.BigEndian.Uint32(b[p:]))
	p += 4 + dl + 16
	if p+4 > len(b) {
		return nil
	}
	l := int(binary.BigEndian.Uint32(b[p:]))
	p += 4
	if p+l > len(b) || l < 0 {
		return nil
	}
	return &Picture{mime, b[p : p+l]}
}

func sniffMIME(b []byte) string {
	switch {
	case len(b) > 3 && b[0] == 0xFF && b[1] == 0xD8:
		return "image/jpeg"
	case len(b) > 8 && string(b[1:4]) == "PNG":
		return "image/png"
	case len(b) > 4 && string(b[:3]) == "GIF":
		return "image/gif"
	case len(b) > 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WEBP":
		return "image/webp"
	case len(b) > 2 && string(b[:2]) == "BM":
		return "image/bmp"
	}
	return "application/octet-stream"
}

func ReadDetails(path string) *Details {
	d := &Details{}
	f, err := os.Open(path)
	if err != nil {
		return d
	}
	defer f.Close()
	st, _ := f.Stat()
	size := st.Size()
	ext := strings.ToLower(filepath.Ext(path))
	fromID3 := func(t *id3Tag) {
		for _, fr := range t.Frames {
			switch fr.ID {
			case "USLT":
				if d.Lyrics == "" {
					d.Lyrics = id3Lyrics(fr)
				}
			case "SYLT":
				if d.SyncedLyrics == "" {
					d.SyncedLyrics = id3Sylt(fr)
				}
			case "COMM":
				if len(fr.Data) > 4 && d.Comment == "" {
					enc := fr.Data[0]
					dd, rest := splitTerm(enc, fr.Data[4:])
					if strings.ToLower(decodeText(enc, dd)) != "itunnorm" {
						d.Comment = decodeText(enc, rest)
					}
				}
			case "APIC":
				if d.Pic == nil && len(fr.Data) > 4 {
					enc := fr.Data[0]
					rest := fr.Data[1:]
					var mime string
					if fr.ID == "APIC" {
						mb, r2 := splitTerm(0, rest)
						mime = string(mb)
						if len(r2) < 1 {
							continue
						}
						_, r3 := splitTerm(enc, r2[1:])
						if mime == "-->" || mime == "" || !strings.HasPrefix(mime, "image/") {
							mime = sniffMIME(r3)
						}
						d.Pic = &Picture{mime, r3}
					}
				}
			}
		}
	}
	switch ext {
	case ".mp3", ".mp2", ".aif", ".aiff", ".dsf", ".aac":
		if t, err := readID3v2(f); err == nil {
			fromID3(t)
		}
	case ".flac":
		start := int64(0)
		if t, err := readID3v2(f); err == nil {
			start = t.Size
		}
		bl, _, _ := readFLACBlocks(f, start)
		for _, b := range bl {
			switch b.Type {
			case 4:
				vc := parseVorbisComment(b.Data)
				d.Lyrics = firstNonEmpty(vc.get("LYRICS"), vc.get("UNSYNCEDLYRICS"))
				d.SyncedLyrics = vc.get("SYNCEDLYRICS")
				d.Comment = firstNonEmpty(vc.get("COMMENT"), vc.get("DESCRIPTION"))
			case 6:
				if d.Pic == nil {
					d.Pic = parseFLACPicture(b.Data)
				}
			}
		}
	case ".ogg", ".oga", ".opus":
		pk, _, _ := oggHeaders(f, 2)
		if len(pk) >= 2 {
			var vc vcomment
			if bytes.HasPrefix(pk[1], []byte("OpusTags")) {
				vc = parseVorbisComment(pk[1][8:])
			} else if len(pk[1]) > 7 {
				vc = parseVorbisComment(pk[1][7:])
			}
			d.Lyrics = firstNonEmpty(vc.get("LYRICS"), vc.get("UNSYNCEDLYRICS"))
			d.Comment = firstNonEmpty(vc.get("COMMENT"), vc.get("DESCRIPTION"))
			if mp := vc.get("METADATA_BLOCK_PICTURE"); mp != "" {
				if raw, err := base64.StdEncoding.DecodeString(mp); err == nil {
					d.Pic = parseFLACPicture(raw)
				}
			}
		}
	case ".m4a", ".m4b", ".mp4":
		moov, ok := mp4Find(f, 0, size, "moov")
		if ok {
			if ilst, ok := mp4Path(f, moov.Off+moov.HdrLen, moov.Off+moov.Size, "udta", "meta", "ilst"); ok {
				for _, it := range mp4Children(f, ilst.Off+ilst.HdrLen, ilst.Off+ilst.Size) {
					dd, ok := mp4Find(f, it.Off+it.HdrLen, it.Off+it.Size, "data")
					if !ok || dd.Size < dd.HdrLen+8 {
						continue
					}
					b := make([]byte, min64(dd.Size-dd.HdrLen, 16<<20))
					f.ReadAt(b, dd.Off+dd.HdrLen)
					pl := b[8:]
					switch it.Type {
					case "\xa9lyr":
						d.Lyrics = string(pl)
					case "\xa9cmt":
						d.Comment = string(pl)
					case "covr":
						d.Pic = &Picture{sniffMIME(pl), pl}
					}
				}
			}
		}
	case ".wav":
		// no-op
	}
	return d
}

func firstNonEmpty(a ...string) string {
	for _, s := range a {
		if s != "" {
			return s
		}
	}
	return ""
}
