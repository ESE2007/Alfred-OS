package main

import (
	"archive/zip"
	"bytes"
	"testing"
)

func fakePE(machine uint16) []byte {
	b := make([]byte, 0x100)
	b[0], b[1] = 'M', 'Z'
	b[0x3c] = 0x80
	copy(b[0x80:], "PE\x00\x00")
	b[0x84], b[0x85] = byte(machine), byte(machine>>8)
	return b
}

func TestExtractLoader(t *testing.T) {
	_, want := loaderMachine()
	other := uint16(0x14c)
	if want == 0x14c {
		other = 0x8664
	}
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, m := range map[string]uint16{
		"build/native/x64/WebView2Loader.dll":        0x8664,
		"build/native/x86/WebView2Loader.dll":        0x14c,
		"build/native/arm64/WebView2Loader.dll":      0xaa64,
		"runtimes/win-x64/native/WebView2Loader.dll": 0x8664,
		"runtimes/win-x86/native/WebView2Loader.dll": 0x14c,
		"lib/net45/Microsoft.Web.WebView2.Core.dll":  other,
	} {
		w, _ := zw.Create(name)
		w.Write(fakePE(m))
	}
	zw.Close()
	b, err := extractLoader(buf.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	if peMachine(b) != want {
		t.Fatalf("machine %x want %x", peMachine(b), want)
	}
	if _, err := extractLoader([]byte("nope")); err == nil {
		t.Fatal("expected error")
	}
}

func TestVerLess(t *testing.T) {
	if !verLess("1.0.1823.32", "1.0.2210.55") || verLess("1.0.2210.55", "1.0.2210.55") || verLess("1.0.3000.1", "1.0.2999.9") {
		t.Fatal("verLess")
	}
}

func TestPeMachineRejectsGarbage(t *testing.T) {
	if peMachine([]byte("hello")) != 0 || peMachine(make([]byte, 100)) != 0 {
		t.Fatal("garbage accepted")
	}
}
