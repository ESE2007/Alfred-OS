package main

import (
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

var (
	logMu sync.Mutex
	logF  *os.File
)

// initLog opens <data>/tonada.log (rotated at 512 KB). It is only a diagnostic aid:
// failures are ignored and logf then does nothing.
func initLog(dir string) {
	p := filepath.Join(dir, "tonada.log")
	if st, err := os.Stat(p); err == nil && st.Size() > 512<<10 {
		os.Remove(p + ".old")
		os.Rename(p, p+".old")
	}
	f, err := os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err == nil {
		logMu.Lock()
		logF = f
		logMu.Unlock()
	}
}

func logf(format string, a ...any) {
	logMu.Lock()
	defer logMu.Unlock()
	if logF == nil {
		return
	}
	fmt.Fprintf(logF, "%s  %s\n", time.Now().Format("2006-01-02 15:04:05"), fmt.Sprintf(format, a...))
}
