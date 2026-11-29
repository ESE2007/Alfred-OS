//go:build !windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
)

// processAlive reports whether a process with this pid exists (signal 0).
func processAlive(pid int) bool {
	err := syscall.Kill(pid, 0)
	return err == nil || err == syscall.EPERM
}

func hideWindow(c *exec.Cmd) {}

func revealInFileManager(p string) {
	exec.Command("xdg-open", filepath.Dir(p)).Start()
}

func openURL(u string) { exec.Command("xdg-open", u).Start() }

func defaultDataDir() string {
	if d := os.Getenv("TONADA_DATA"); d != "" {
		return d
	}
	h, _ := os.UserHomeDir()
	return filepath.Join(h, ".config", "Tonada")
}

func findBrowser() string {
	for _, n := range []string{"microsoft-edge", "google-chrome", "chromium", "chromium-browser"} {
		if p, err := exec.LookPath(n); err == nil {
			return p
		}
	}
	return ""
}

func uninstallerPath() string { return "" }

func launchUninstaller() error { return os.ErrNotExist }
