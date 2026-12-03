package main

// Tag writing: MP3 (ID3v2.4), FLAC (Vorbis comment + picture) and M4A (iTunes atoms).
// Files are rewritten into a temp file, verified by re-reading, then atomically replaced.

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

type TagEdit struct {
	Fields    map[string]string // only keys present are changed
	Art       []byte
	ArtSet    bool
	ArtRemove bool
}

func (e *TagEdit) has(k string) bool { _, ok := e.Fields[k]; return ok }

var lrcStamp = regexp.MustCompile(`\[(\d+):(\d+(?:[.:]\d+)?)\]`)

type lrcLine struct {
	Ms   uint32
	Text string
}

func parseLRC(text string) []lrcLine {
	var out []lrcLine
	for _, ln := range strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n") {
		locs := lrcStamp.FindAllStringSubmatchIndex(ln, -1)
		if len(locs) == 0 {
			continue
		}
		txt := strings.TrimSpace(ln[locs[len(locs)-1][1]:])
		for _, l := range locs {
			mm, _ := strconv.Atoi(ln[l[2]:l[3]])
			sec := strings.ReplaceAll(ln[l[4]:l[5]], ":", ".")
			s, _ := strconv.ParseFloat(sec, 64)
			out = append(out, lrcLine{uint32((float64(mm)*60 + s) * 1000), txt})
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Ms < out[j].Ms })
	return out
}

func WriteTags(path string, e *TagEdit) error {
	var err error
	switch strings.ToLower(filepath.Ext(path)) {
	case ".mp3":
		err = writeMP3(path, e)
	case ".flac":
		err = writeFLAC(path, e)
	case ".m4a", ".m4b", ".mp4":
		err = writeM4A(path, e)
	default:
		return errors.New("unsupported format")
	}
	return err
}

// replaceFile writes via build() into a temp file next to path, verifies, then renames.
func replaceFile(path string, build func(out io.Writer, src *os.File) error) error {
	src, err := os.Open(path)
	if err != nil {
		return err
	}
	tmp := path + ".tonada-tmp"
	out, err := os.Create(tmp)
	if err != nil {
		src.Close()
		return err
	}
	err = build(out, src)
	src.Close()
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		if m, rerr := ReadMeta(tmp); rerr != nil || (m.Duration == 0 && false) {
			err = errors.New("verification failed")
		}
	}
	if err != nil {
		os.Remove(tmp)
		return err
	}
	if st, e2 := os.Stat(path); e2 == nil {
		os.Chmod(tmp, st.Mode())
	}
	if err = os.Rename(tmp, path); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}

// ---------------------------------------------------------------------------------------------
// MP3

func syncsafeBytes(n int) []byte {
	return []byte{byte(n >> 21 & 0x7f), byte(n >> 14 & 0x7f), byte(n >> 7 & 0x7f), byte(n & 0x7f)}
}

func id3TextFrame(id, s string) id3Frame {
	return id3Frame{id, append([]byte{3}, []byte(s)...)}
}

func removeFrames(fr []id3Frame, ids ...string) []id3Frame {
	out := fr[:0:0]
outer:
	for _, f := range fr {
		for _, id := range ids {
			if f.ID == id {
				continue outer
			}
		}
		out = append(out, f)
	}
	return out
}

func setID3Text(fr []id3Frame, id, val string, aliases ...string) []id3Frame {
	fr = removeFrames(fr, append([]string{id}, aliases...)...)
	if val != "" {
		fr = append(fr, id3TextFrame(id, val))
	}
	return fr
}

func buildSYLT(lines []lrcLine) id3Frame {
	b := []byte{3, 'e', 'n', 'g', 2, 1, 0} // enc utf8, lang, ms timestamps, type lyrics, empty descriptor
	for _, l := range lines {
		b = append(b, []byte(l.Text)...)
		b = append(b, 0)
		var ts [4]byte
		binary.BigEndian.PutUint32(ts[:], l.Ms)
		b = append(b, ts[:]...)
	}
	return id3Frame{"SYLT", b}
}

func writeMP3(path string, e *TagEdit) error {
	return replaceFile(path, func(out io.Writer, src *os.File) error {
		st, _ := src.Stat()
		var frames []id3Frame
		var audioStart int64
		oldVer := byte(4)
		if t, err := readID3v2(src); err == nil {
			frames = t.Frames
			audioStart = t.Size
			oldVer = t.Version
		}
		// drop obsolete v2.3 frames (convert TYER)
		if oldVer < 4 {
			var yr string
			for _, f := range frames {
				if f.ID == "TYER" {
					yr = id3Text(f)
				}
			}
			frames = removeFrames(frames, "TYER", "TDAT", "TIME", "TRDA", "TSIZ", "EQUA", "RVAD", "IPLS")
			if yr != "" && !hasFrame(frames, "TDRC") {
				frames = append(frames, id3TextFrame("TDRC", yr))
			}
		}
		f := e.Fields
		if e.has("title") {
			frames = setID3Text(frames, "TIT2", f["title"])
		}
		if e.has("artist") {
			frames = setID3Text(frames, "TPE1", f["artist"])
		}
		if e.has("album") {
			frames = setID3Text(frames, "TALB", f["album"])
		}
		if e.has("albumArtist") {
			frames = setID3Text(frames, "TPE2", f["albumArtist"])
		}
		if e.has("genre") {
			frames = setID3Text(frames, "TCON", f["genre"])
		}
		if e.has("composer") {
			frames = setID3Text(frames, "TCOM", f["composer"])
		}
		if e.has("year") {
			frames = setID3Text(frames, "TDRC", f["year"], "TDRL")
		}
		keepTotal := func(id, nv string) string {
			for _, fr := range frames {
				if fr.ID == id {
					old := id3Text(fr)
					if i := strings.Index(old, "/"); i > 0 && nv != "" && !strings.Contains(nv, "/") {
						return nv + old[i:]
					}
				}
			}
			return nv
		}
		if e.has("track") {
			frames = setID3Text(frames, "TRCK", keepTotal("TRCK", f["track"]))
		}
		if e.has("disc") {
			frames = setID3Text(frames, "TPOS", keepTotal("TPOS", f["disc"]))
		}
		if e.has("comment") {
			frames = removeFrames(frames, "COMM")
			if f["comment"] != "" {
				frames = append(frames, id3Frame{"COMM", append([]byte{3, 'e', 'n', 'g', 0}, []byte(f["comment"])...)})
			}
		}
		if e.has("lyrics") {
			frames = removeFrames(frames, "USLT")
			if f["lyrics"] != "" {
				frames = append(frames, id3Frame{"USLT", append([]byte{3, 'e', 'n', 'g', 0}, []byte(f["lyrics"])...)})
			}
		}
		if e.has("synced") {
			frames = removeFrames(frames, "SYLT")
			if lines := parseLRC(f["synced"]); len(lines) > 0 {
				frames = append(frames, buildSYLT(lines))
			}
		}
		if e.ArtRemove || e.ArtSet {
			frames = removeFrames(frames, "APIC")
		}
		if e.ArtSet && len(e.Art) > 0 {
			b := []byte{0}
			b = append(b, []byte(sniffMIME(e.Art))...)
			b = append(b, 0, 3, 0)
			b = append(b, e.Art...)
			frames = append(frames, id3Frame{"APIC", b})
		}
		// serialise
		var body bytes.Buffer
		for _, fr := range frames {
			if len(fr.ID) != 4 {
				continue
			}
			body.WriteString(fr.ID)
			body.Write(syncsafeBytes(len(fr.Data)))
			body.Write([]byte{0, 0})
			body.Write(fr.Data)
		}
		body.Write(make([]byte, 256)) // small padding
		hdr := append([]byte("ID3\x04\x00\x00"), syncsafeBytes(body.Len())...)
		if _, err := out.Write(hdr); err != nil {
			return err
		}
		if _, err := out.Write(body.Bytes()); err != nil {
			return err
		}
		if _, err := src.Seek(audioStart, io.SeekStart); err != nil {
			return err
		}
		_, err := io.CopyN(out, src, st.Size()-audioStart)
		return err
	})
}

func hasFrame(fr []id3Frame, id string) bool {
	for _, f := range fr {
		if f.ID == id {
			return true
		}
	}
	return false
}

// ---------------------------------------------------------------------------------------------
// FLAC

func vorbisCommentBytes(vc vcomment) []byte {
	var b bytes.Buffer
	v := vc.Vendor
	if v == "" {
		v = "Tonada"
	}
	binary.Write(&b, binary.LittleEndian, uint32(len(v)))
	b.WriteString(v)
	binary.Write(&b, binary.LittleEndian, uint32(len(vc.Items)))
	for _, it := range vc.Items {
		s := it[0] + "=" + it[1]
		binary.Write(&b, binary.LittleEndian, uint32(len(s)))
		b.WriteString(s)
	}
	return b.Bytes()
}

func (vc *vcomment) set(val string, keys ...string) {
	out := vc.Items[:0:0]
	for _, it := range vc.Items {
		skip := false
		for _, k := range keys {
			if it[0] == k {
				skip = true
			}
		}
		if !skip {
			out = append(out, it)
		}
	}
	vc.Items = out
	if val != "" {
		vc.Items = append(vc.Items, [2]string{keys[0], val})
	}
}

func flacPictureBlock(img []byte) []byte {
	var b bytes.Buffer
	be := func(n uint32) { binary.Write(&b, binary.BigEndian, n) }
	mime := sniffMIME(img)
	be(3)
	be(uint32(len(mime)))
	b.WriteString(mime)
	be(0)
	be(0)
	be(0)
	be(0)
	be(0)
	be(uint32(len(img)))
	b.Write(img)
	return b.Bytes()
}

func writeFLAC(path string, e *TagEdit) error {
	return replaceFile(path, func(out io.Writer, src *os.File) error {
		st, _ := src.Stat()
		var start int64
		if t, err := readID3v2(src); err == nil {
			start = t.Size
		}
		blocks, audioStart, err := readFLACBlocks(src, start)
		if err != nil && len(blocks) == 0 {
			return err
		}
		var vc vcomment
		var kept []flacBlock
		for _, b := range blocks {
			switch b.Type {
			case 4:
				vc = parseVorbisComment(b.Data)
			case 1: // padding
			case 6:
				if !(e.ArtRemove || e.ArtSet) {
					kept = append(kept, b)
				}
			default:
				kept = append(kept, b)
			}
		}
		f := e.Fields
		if e.has("title") {
			vc.set(f["title"], "TITLE")
		}
		if e.has("artist") {
			vc.set(f["artist"], "ARTIST")
		}
		if e.has("album") {
			vc.set(f["album"], "ALBUM")
		}
		if e.has("albumArtist") {
			vc.set(f["albumArtist"], "ALBUMARTIST", "ALBUM ARTIST")
		}
		if e.has("genre") {
			vc.set(f["genre"], "GENRE")
		}
		if e.has("composer") {
			vc.set(f["composer"], "COMPOSER")
		}
		if e.has("year") {
			vc.set(f["year"], "DATE", "YEAR")
		}
		if e.has("track") {
			vc.set(f["track"], "TRACKNUMBER")
		}
		if e.has("disc") {
			vc.set(f["disc"], "DISCNUMBER")
		}
		if e.has("comment") {
			vc.set(f["comment"], "COMMENT", "DESCRIPTION")
		}
		if e.has("lyrics") {
			vc.set(f["lyrics"], "LYRICS", "UNSYNCEDLYRICS")
		}
		if e.has("synced") {
			vc.set(f["synced"], "SYNCEDLYRICS")
		}
		// order: STREAMINFO first
		var final []flacBlock
		for _, b := range kept {
			if b.Type == 0 {
				final = append(final, b)
			}
		}
		for _, b := range kept {
			if b.Type != 0 {
				final = append(final, b)
			}
		}
		final = append(final, flacBlock{4, vorbisCommentBytes(vc)})
		if e.ArtSet && len(e.Art) > 0 {
			final = append(final, flacBlock{6, flacPictureBlock(e.Art)})
		}
		final = append(final, flacBlock{1, make([]byte, 1024)})
		if _, err := out.Write([]byte("fLaC")); err != nil {
			return err
		}
		for i, b := range final {
			h := b.Type
			if i == len(final)-1 {
				h |= 0x80
			}
			l := len(b.Data)
			if _, err := out.Write([]byte{h, byte(l >> 16), byte(l >> 8), byte(l)}); err != nil {
				return err
			}
			if _, err := out.Write(b.Data); err != nil {
				return err
			}
		}
		if _, err := src.Seek(audioStart, io.SeekStart); err != nil {
			return err
		}
		_, err = io.CopyN(out, src, st.Size()-audioStart)
		return err
	})
}

// ---------------------------------------------------------------------------------------------
// M4A

func mp4Box(typ string, payload ...[]byte) []byte {
	n := 8
	for _, p := range payload {
		n += len(p)
	}
	b := make([]byte, 8, n)
	binary.BigEndian.PutUint32(b, uint32(n))
	copy(b[4:], typ)
	for _, p := range payload {
		b = append(b, p...)
	}
	return b
}

func mp4Data(flags uint32, payload []byte) []byte {
	h := make([]byte, 8)
	binary.BigEndian.PutUint32(h, flags)
	return mp4Box("data", h, payload)
}

func writeM4A(path string, e *TagEdit) error {
	return replaceFile(path, func(out io.Writer, src *os.File) error {
		st, _ := src.Stat()
		size := st.Size()
		moov, ok := mp4Find(src, 0, size, "moov")
		if !ok {
			return errors.New("no moov")
		}
		moovBytes := make([]byte, moov.Size)
		if _, err := src.ReadAt(moovBytes, moov.Off); err != nil {
			return err
		}
		// existing structure
		ms, me := moov.Off+moov.HdrLen, moov.Off+moov.Size
		var udtaChildren [][]byte // udta children except meta
		var metaChildren [][]byte // meta children except ilst/free
		var items []mp4Atom
		raw := func(a mp4Atom) []byte { return moovBytes[a.Off-moov.Off : a.Off-moov.Off+a.Size] }
		udta, hasUdta := mp4Find(src, ms, me, "udta")
		if hasUdta {
			for _, c := range mp4Children(src, udta.Off+udta.HdrLen, udta.Off+udta.Size) {
				if c.Type == "meta" {
					for _, mc := range mp4Children(src, c.Off+c.HdrLen+4, c.Off+c.Size) {
						switch mc.Type {
						case "ilst":
							items = mp4Children(src, mc.Off+mc.HdrLen, mc.Off+mc.Size)
						case "free", "skip":
						default:
							metaChildren = append(metaChildren, raw(mc))
						}
					}
				} else {
					udtaChildren = append(udtaChildren, raw(c))
				}
			}
		}
		hasHdlr := false
		for _, c := range metaChildren {
			if string(c[4:8]) == "hdlr" {
				hasHdlr = true
			}
		}
		if !hasHdlr {
			hd := []byte{0, 0, 0, 0, 0, 0, 0, 0, 'm', 'd', 'i', 'r', 'a', 'p', 'p', 'l', 0, 0, 0, 0, 0, 0, 0, 0, 0}
			metaChildren = append([][]byte{mp4Box("hdlr", hd)}, metaChildren...)
		}
		replaced := map[string]bool{}
		f := e.Fields
		newItems := map[string][]byte{}
		text := func(k, typ string) {
			if e.has(k) {
				replaced[typ] = true
				if f[k] != "" {
					newItems[typ] = mp4Box(typ, mp4Data(1, []byte(f[k])))
				}
			}
		}
		text("title", "\xa9nam")
		text("artist", "\xa9ART")
		text("album", "\xa9alb")
		text("albumArtist", "aART")
		text("composer", "\xa9wrt")
		text("year", "\xa9day")
		text("comment", "\xa9cmt")
		text("lyrics", "\xa9lyr")
		if e.has("genre") {
			replaced["\xa9gen"], replaced["gnre"] = true, true
			if f["genre"] != "" {
				newItems["\xa9gen"] = mp4Box("\xa9gen", mp4Data(1, []byte(f["genre"])))
			}
		}
		num := func(k, typ string) {
			if e.has(k) {
				replaced[typ] = true
				n := parseNum(f[k])
				if n > 0 {
					p := make([]byte, 8)
					binary.BigEndian.PutUint16(p[2:], uint16(n))
					newItems[typ] = mp4Box(typ, mp4Data(0, p))
				}
			}
		}
		num("track", "trkn")
		num("disc", "disk")
		if e.ArtRemove || e.ArtSet {
			replaced["covr"] = true
			if e.ArtSet && len(e.Art) > 0 {
				fl := uint32(13)
				if sniffMIME(e.Art) == "image/png" {
					fl = 14
				}
				newItems["covr"] = mp4Box("covr", mp4Data(fl, e.Art))
			}
		}
		var ilst []byte
		for _, it := range items {
			if replaced[it.Type] {
				continue
			}
			ilst = append(ilst, raw(it)...)
		}
		keys := make([]string, 0, len(newItems))
		for k := range newItems {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			ilst = append(ilst, newItems[k]...)
		}
		metaPayload := []byte{0, 0, 0, 0}
		for _, c := range metaChildren {
			metaPayload = append(metaPayload, c...)
		}
		metaPayload = append(metaPayload, mp4Box("ilst", ilst)...)
		newUdta := mp4Box("udta", append(bytes.Join(udtaChildren, nil), mp4Box("meta", metaPayload)...))
		// rebuild moov
		var moovBody []byte
		for _, c := range mp4Children(src, ms, me) {
			if c.Type != "udta" {
				moovBody = append(moovBody, raw(c)...)
			}
		}
		moovBody = append(moovBody, newUdta...)
		newMoov := mp4Box("moov", moovBody)
		delta := int64(len(newMoov)) - moov.Size
		// adjust chunk offsets when mdat follows moov
		if delta != 0 {
			if mdat, ok := mp4Find(src, 0, size, "mdat"); ok && mdat.Off > moov.Off {
				adjustChunkOffsets(newMoov, delta)
			}
		}
		if _, err := io.Copy(out, io.NewSectionReader(src, 0, moov.Off)); err != nil {
			return err
		}
		if _, err := out.Write(newMoov); err != nil {
			return err
		}
		_, err := io.Copy(out, io.NewSectionReader(src, moov.Off+moov.Size, size-moov.Off-moov.Size))
		return err
	})
}

// adjustChunkOffsets walks the moov buffer and adds delta to every stco/co64 entry.
func adjustChunkOffsets(moov []byte, delta int64) {
	var walk func(b []byte)
	containers := map[string]bool{"moov": true, "trak": true, "mdia": true, "minf": true, "stbl": true}
	walk = func(b []byte) {
		pos := 0
		for pos+8 <= len(b) {
			sz := int(binary.BigEndian.Uint32(b[pos:]))
			typ := string(b[pos+4 : pos+8])
			if sz < 8 || pos+sz > len(b) {
				return
			}
			body := b[pos+8 : pos+sz]
			switch {
			case containers[typ]:
				walk(body)
			case typ == "stco" && len(body) >= 8:
				n := int(binary.BigEndian.Uint32(body[4:]))
				for i := 0; i < n && 8+i*4+4 <= len(body); i++ {
					v := int64(binary.BigEndian.Uint32(body[8+i*4:]))
					binary.BigEndian.PutUint32(body[8+i*4:], uint32(v+delta))
				}
			case typ == "co64" && len(body) >= 8:
				n := int(binary.BigEndian.Uint32(body[4:]))
				for i := 0; i < n && 8+i*8+8 <= len(body); i++ {
					v := int64(binary.BigEndian.Uint64(body[8+i*8:]))
					binary.BigEndian.PutUint64(body[8+i*8:], uint64(v+delta))
				}
			}
			pos += sz
		}
	}
	walk(moov)
}

var _ = fmt.Sprint
