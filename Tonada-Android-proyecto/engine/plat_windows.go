//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"unsafe"
)

func hideWindow(c *exec.Cmd) {
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
}

func revealInFileManager(p string) {
	c := exec.Command("explorer.exe", "/select,"+filepath.Clean(p))
	c.Start()
}

func openURL(u string) {
	c := exec.Command("rundll32", "url.dll,FileProtocolHandler", u)
	hideWindow(c)
	c.Start()
}

func defaultDataDir() string {
	if d := os.Getenv("APPDATA"); d != "" {
		return filepath.Join(d, "Tonada")
	}
	h, _ := os.UserHomeDir()
	return filepath.Join(h, "AppData", "Roaming", "Tonada")
}

func findBrowser() string {
	cands := []string{}
	for _, env := range []string{"ProgramFiles(x86)", "ProgramFiles", "ProgramW6432", "LOCALAPPDATA"} {
		b := os.Getenv(env)
		if b == "" {
			continue
		}
		cands = append(cands,
			filepath.Join(b, "Microsoft", "Edge", "Application", "msedge.exe"),
			filepath.Join(b, "Google", "Chrome", "Application", "chrome.exe"),
			filepath.Join(b, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
			filepath.Join(b, "Chromium", "Application", "chrome.exe"),
		)
	}
	for _, c := range cands {
		if fileExists(c) {
			return c
		}
	}
	for _, n := range []string{"msedge.exe", "chrome.exe"} {
		if p, err := exec.LookPath(n); err == nil {
			return p
		}
	}
	return ""
}

// uninstallerPath returns Uninstall.exe next to Tonada.exe, or "" when not installed via the installer.
func uninstallerPath() string {
	// the desktop shell (Electron / NSIS) tells us where its uninstaller is
	if p := os.Getenv("TONADA_UNINSTALLER"); p != "" {
		if _, err := os.Stat(p); err == nil {
			return p
		}
		return ""
	}
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	p := filepath.Join(filepath.Dir(exe), "Uninstall.exe")
	if _, err := os.Stat(p); err != nil {
		return ""
	}
	return p
}

// launchUninstaller starts the uninstall wizard (it closes Tonada itself).
func launchUninstaller() error {
	p := uninstallerPath()
	if p == "" {
		return os.ErrNotExist
	}
	if os.Getenv("TONADA_UNINSTALLER") != "" {
		return exec.Command(p).Start() // NSIS uninstaller: its own wizard, closes the app itself
	}
	return exec.Command(p, "/uninstall").Start()
}

// processAlive is only used on other systems (Windows blocks on the process handle instead).
func processAlive(pid int) bool { return true }

// totalRAM returns the physical memory in bytes (0 when unknown).
func totalRAM() uint64 {
	type memStatusEx struct {
		Length                                                                                          uint32
		MemoryLoad                                                                                      uint32
		TotalPhys, AvailPhys, TotalPageFile, AvailPageFile, TotalVirtual, AvailVirtual, AvailExtVirtual uint64
	}
	var m memStatusEx
	m.Length = uint32(unsafe.Sizeof(m))
	p, err := syscall.LoadDLL("kernel32.dll")
	if err != nil {
		return 0
	}
	f, err := p.FindProc("GlobalMemoryStatusEx")
	if err != nil {
		return 0
	}
	if r, _, _ := f.Call(uintptr(unsafe.Pointer(&m))); r == 0 {
		return 0
	}
	return m.TotalPhys
}

// powerAction: "shutdown" (30 s grace, cancellable with "cancel"), "sleep", "cancel".
func powerAction(kind string) error {
	var c *exec.Cmd
	switch kind {
	case "shutdown":
		c = exec.Command("shutdown.exe", "/s", "/t", "30", "/c", "Tonada: sleep timer")
	case "cancel":
		c = exec.Command("shutdown.exe", "/a")
	case "sleep":
		c = exec.Command("rundll32.exe", "powrprof.dll,SetSuspendState", "0,1,0")
	default:
		return os.ErrInvalid
	}
	hideWindow(c)
	return c.Start()
}

const canPower = true
