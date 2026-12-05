package main

import (
	"bufio"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

func utf16ToStringLE(b []byte) string { return utf16ToString(b, binary.LittleEndian) }

func utf8Valid(b []byte) bool { return utf8.Valid(b) }

func wavHeader(ch, rate, bits int, dataLen int64) []byte {
	h := make([]byte, 44)
	copy(h, "RIFF")
	binary.LittleEndian.PutUint32(h[4:], uint32(36+dataLen))
	copy(h[8:], "WAVEfmt ")
	binary.LittleEndian.PutUint32(h[16:], 16)
	binary.LittleEndian.PutUint16(h[20:], 1)
	binary.LittleEndian.PutUint16(h[22:], uint16(ch))
	binary.LittleEndian.PutUint32(h[24:], uint32(rate))
	binary.LittleEndian.PutUint32(h[28:], uint32(rate*ch*bits/8))
	binary.LittleEndian.PutUint16(h[32:], uint16(ch*bits/8))
	binary.LittleEndian.PutUint16(h[34:], uint16(bits))
	copy(h[36:], "data")
	binary.LittleEndian.PutUint32(h[40:], uint32(dataLen))
	return h
}

// transcode returns the path of a cached WAV for formats the browser cannot decode itself.
func (a *App) transcode(t *Track) (string, error) {
	a.tcMu.Lock()
	defer a.tcMu.Unlock()
	dir := filepath.Join(a.dataDir, "cache", "tc")
	os.MkdirAll(dir, 0o755)
	out := filepath.Join(dir, fmt.Sprintf("%s-%d.wav", t.ID, t.MTime))
	if st, err := os.Stat(out); err == nil && st.Size() > 44 {
		return out, nil
	}
	tmp := out + ".part"
	var err error
	switch strings.ToLower(filepath.Ext(t.Path)) {
	case ".aif", ".aiff", ".aifc":
		err = aiffToWAV(t.Path, tmp)
		if err != nil {
			err = ffmpegToWAV(t.Path, tmp)
		}
	case ".dsf":
		err = dsfToWAV(t.Path, tmp)
	default:
		err = ffmpegToWAV(t.Path, tmp)
	}
	if err != nil {
		os.Remove(tmp)
		return "", err
	}
	return out, os.Rename(tmp, out)
}

func ffmpegToWAV(src, dst string) error {
	ff := ffmpegPath()
	if ff == "" {
		return errNoFFmpeg
	}
	cmd := exec.Command(ff, "-y", "-hide_banner", "-loglevel", "error", "-i", src, "-vn", "-f", "wav", dst)
	hideWindow(cmd)
	if b, err := cmd.CombinedOutput(); err != nil {
		return errors.New(strings.TrimSpace(string(b)))
	}
	return nil
}

func aiffToWAV(src, dst string) error {
	f, err := os.Open(src)
	if err != nil {
		return err
	}
	defer f.Close()
	st, _ := f.Stat()
	var hd [12]byte
	f.ReadAt(hd[:], 0)
	if string(hd[:4]) != "FORM" {
		return errors.New("not aiff")
	}
	comp := string(hd[8:12]) == "AIFC"
	pos := int64(12)
	var ch, bits, rate int
	var dataOff, dataLen int64
	for pos+8 <= st.Size() {
		var c [8]byte
		f.ReadAt(c[:], pos)
		sz := int64(binary.BigEndian.Uint32(c[4:]))
		body := pos + 8
		switch string(c[:4]) {
		case "COMM":
			b := make([]byte, 22)
			f.ReadAt(b, body)
			ch = int(binary.BigEndian.Uint16(b))
			bits = int(binary.BigEndian.Uint16(b[6:]))
			rate = int(ext80(b[8:18]))
			if comp && sz >= 22 {
				t := string(b[18:22])
				if t != "NONE" && t != "twos" {
					return errors.New("compressed AIFC")
				}
			}
		case "SSND":
			var o [8]byte
			f.ReadAt(o[:], body)
			off := int64(binary.BigEndian.Uint32(o[:4]))
			dataOff = body + 8 + off
			dataLen = sz - 8 - off
		}
		pos = body + sz + sz&1
	}
	if ch == 0 || dataLen <= 0 || bits == 0 {
		return errors.New("bad aiff")
	}
	bytesPer := (bits + 7) / 8
	outBits := bytesPer * 8
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer out.Close()
	w := bufio.NewWriterSize(out, 1<<20)
	w.Write(wavHeader(ch, rate, outBits, dataLen))
	r := bufio.NewReaderSize(io.NewSectionReader(f, dataOff, dataLen), 1<<20)
	buf := make([]byte, bytesPer*ch*1024)
	for {
		n, err := io.ReadFull(r, buf)
		n -= n % bytesPer
		for i := 0; i < n; i += bytesPer {
			sm := buf[i : i+bytesPer]
			if bytesPer == 1 {
				sm[0] += 128
			} else {
				for a, b := 0, bytesPer-1; a < b; a, b = a+1, b-1 {
					sm[a], sm[b] = sm[b], sm[a]
				}
			}
		}
		w.Write(buf[:n])
		if err != nil {
			break
		}
	}
	return w.Flush()
}

// dsfToWAV decimates 1-bit DSD to 44.1 kHz (or 48 kHz multiples) 24-bit PCM with a triangular FIR.
func dsfToWAV(src, dst string) error {
	f, err := os.Open(src)
	if err != nil {
		return err
	}
	defer f.Close()
	st, _ := f.Stat()
	var h [92]byte
	f.ReadAt(h[:], 0)
	if string(h[:4]) != "DSD " || string(h[28:32]) != "fmt " {
		return errors.New("not dsf")
	}
	ch := int(binary.LittleEndian.Uint32(h[52:]))
	rate := int(binary.LittleEndian.Uint32(h[56:]))
	bitsPer := int(binary.LittleEndian.Uint32(h[60:])) // 1 = LSB first, 8 = MSB first
	samples := int64(binary.LittleEndian.Uint64(h[64:]))
	blk := int(binary.LittleEndian.Uint32(h[72:]))
	if ch < 1 || ch > 8 || blk <= 0 || rate <= 0 {
		return errors.New("bad dsf")
	}
	// data chunk
	dpos := int64(28 + 52)
	var dc [12]byte
	f.ReadAt(dc[:], dpos)
	if string(dc[:4]) != "data" {
		return errors.New("no data chunk")
	}
	dataLen := int64(binary.LittleEndian.Uint64(dc[4:])) - 12
	dataOff := dpos + 12
	if dataOff+dataLen > st.Size() {
		dataLen = st.Size() - dataOff
	}
	outRate := 44100
	if rate%48000 == 0 {
		outRate = 48000
	}
	step := rate / outRate // DSD bits per output sample
	if step < 8 {
		return errors.New("unsupported rate")
	}
	// read all channel data
	perCh := make([][]byte, ch)
	blockSet := int64(blk * ch)
	nBlocks := dataLen / blockSet
	raw := make([]byte, dataLen)
	if _, err := f.ReadAt(raw, dataOff); err != nil && err != io.EOF {
		return err
	}
	for c := range perCh {
		perCh[c] = make([]byte, 0, int(nBlocks)*blk)
	}
	for b := int64(0); b < nBlocks; b++ {
		for c := 0; c < ch; c++ {
			s := b*blockSet + int64(c*blk)
			perCh[c] = append(perCh[c], raw[s:s+int64(blk)]...)
		}
	}
	raw = nil
	totalBits := int64(len(perCh[0])) * 8
	if samples > 0 && samples < totalBits {
		totalBits = samples
	}
	bit := func(c int, i int64) float32 {
		by := perCh[c][i>>3]
		var v byte
		if bitsPer == 1 {
			v = (by >> uint(i&7)) & 1
		} else {
			v = (by >> uint(7-(i&7))) & 1
		}
		return float32(int(v)*2 - 1)
	}
	win := step * 2
	// triangular window weights
	wts := make([]float32, win)
	var sum float32
	for i := 0; i < win; i++ {
		x := float32(i+1) / float32(step)
		if x > 1 {
			x = 2 - x
		}
		wts[i] = x
		sum += x
	}
	for i := range wts {
		wts[i] /= sum
	}
	nOut := (totalBits - int64(win)) / int64(step)
	if nOut <= 0 {
		return errors.New("empty")
	}
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer out.Close()
	w := bufio.NewWriterSize(out, 1<<20)
	w.Write(wavHeader(ch, outRate, 24, nOut*int64(ch)*3))
	frame := make([]byte, ch*3)
	for o := int64(0); o < nOut; o++ {
		base := o * int64(step)
		for c := 0; c < ch; c++ {
			var acc float32
			for i := 0; i < win; i++ {
				acc += bit(c, base+int64(i)) * wts[i]
			}
			acc *= 0.85 // headroom (DSD overshoot)
			v := int32(acc * 8388607)
			if v > 8388607 {
				v = 8388607
			} else if v < -8388608 {
				v = -8388608
			}
			frame[c*3], frame[c*3+1], frame[c*3+2] = byte(v), byte(v>>8), byte(v>>16)
		}
		w.Write(frame)
	}
	return w.Flush()
}
