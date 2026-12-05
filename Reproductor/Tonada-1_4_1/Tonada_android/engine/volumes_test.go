package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestAndroidVolumesFromAppList(t *testing.T) {
	d := t.TempDir()
	os.WriteFile(filepath.Join(d, "volumes.json"), []byte(`[{"name":"Tarjeta SD","path":"/storage/1234-ABCD"},{"name":"Interno","path":"/storage/emulated/0"},{"name":"","path":"/storage/9999-0000"},{"name":"x","path":"relative"}]`), 0o644)
	t.Setenv("TONADA_DATA", d)
	vs := androidVolumes()
	got := map[string]string{}
	for _, v := range vs {
		got[v.Path] = v.Name
	}
	if got["/storage/emulated/0"] != "Almacenamiento interno" || got["/storage/1234-ABCD"] != "Tarjeta SD" || got["/storage/9999-0000"] != "Tarjeta SD (9999-0000)" || len(got) < 3 {
		t.Fatalf("unexpected: %v", got)
	}
	if _, bad := got["relative"]; bad {
		t.Fatal("relative path accepted")
	}
}

func TestFingerprintChanges(t *testing.T) {
	root := t.TempDir()
	os.MkdirAll(filepath.Join(root, "A"), 0o755)
	os.WriteFile(filepath.Join(root, "A", "x.mp3"), []byte("1"), 0o644)
	a := NewApp(t.TempDir())
	get := func() string {
		return fingerprintFor(a, []string{root})
	}
	f1 := get()
	if f1 == "" || f1 != get() {
		t.Fatal("unstable fingerprint")
	}
	os.WriteFile(filepath.Join(root, "A", "y.mp3"), []byte("2"), 0o644)
	if get() == f1 {
		t.Fatal("new song not detected")
	}
}
