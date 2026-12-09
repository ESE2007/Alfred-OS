//go:build !windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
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

// totalRAM returns the physical memory in bytes (0 when unknown).
func totalRAM() uint64 {
	b, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return 0
	}
	for _, ln := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(ln, "MemTotal:") {
			var kb uint64
			fmt.Sscanf(strings.TrimSpace(strings.TrimPrefix(ln, "MemTotal:")), "%d", &kb)
			return kb << 10
		}
	}
	return 0
}

// powerAction is only offered on Windows (the Android engine closes the app instead).
func powerAction(kind string) error { return os.ErrInvalid }

const canPower = false
