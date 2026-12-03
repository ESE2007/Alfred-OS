package main

import (
	"os"
	"runtime"
	"runtime/debug"
	"sync"
)

// Tonada must run on modest PCs (2 cores, 2-4 GB, spinning disks). Everything here is about
// keeping the engine small: a tighter GC, bounded parallelism and a "low end" verdict that the
// UI and the browser launcher use to turn expensive effects off.

var (
	lowEndOnce sync.Once
	lowEndV    bool
)

// lowEnd reports whether this machine is modest: <= 2 logical CPUs or <= 4 GB of RAM.
// TONADA_PERF=lite forces it, TONADA_PERF=full forbids it.
func lowEnd() bool {
	lowEndOnce.Do(func() {
		switch os.Getenv("TONADA_PERF") {
		case "lite":
			lowEndV = true
			return
		case "full":
			return
		}
		ram := totalRAM()
		if isAndroid() { // phones: only genuinely small ones
			lowEndV = ram > 0 && ram <= 3<<30
			return
		}
		lowEndV = runtime.NumCPU() <= 2 || (ram > 0 && ram <= 4<<30)
	})
	return lowEndV
}

// tuneRuntime makes the Go runtime frugal. An explicit GOGC / GOMEMLIMIT from the environment wins.
func tuneRuntime() {
	if os.Getenv("GOGC") == "" {
		if lowEnd() {
			debug.SetGCPercent(40)
		} else {
			debug.SetGCPercent(60)
		}
	}
	if os.Getenv("GOMEMLIMIT") == "" {
		lim := int64(512 << 20)
		if lowEnd() {
			lim = 256 << 20
		}
		debug.SetMemoryLimit(lim) // soft: the GC works harder instead of letting the heap grow past it
	}
	if lowEnd() && runtime.GOMAXPROCS(0) > 2 {
		runtime.GOMAXPROCS(2)
	}
}

// scanWorkers is how many files are read in parallel while scanning: enough to keep an SSD busy,
// few enough not to thrash a spinning disk or starve the player of CPU.
func scanWorkers() int {
	n := runtime.NumCPU()
	if lowEnd() {
		return 2
	}
	if n < 2 {
		n = 2
	}
	if n > 6 {
		n = 6
	}
	return n
}

// releaseMemory hands freed heap back to the OS (after a scan, a large export...).
func releaseMemory() { debug.FreeOSMemory() }
