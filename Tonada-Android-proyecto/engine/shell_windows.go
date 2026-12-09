//go:build windows

package main

import (
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

type winRect struct{ Left, Top, Right, Bottom int32 }

type winMsg struct {
	Hwnd    uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Pt      struct{ X, Y int32 }
}

type wndClassEx struct {
	Size       uint32
	Style      uint32
	WndProc    uintptr
	ClsExtra   int32
	WndExtra   int32
	Instance   uintptr
	Icon       uintptr
	Cursor     uintptr
	Background uintptr
	MenuName   *uint16
	ClassName  *uint16
	IconSm     uintptr
}

var (
	user32   = syscall.NewLazyDLL("user32.dll")
	kernel32 = syscall.NewLazyDLL("kernel32.dll")
	ole32    = syscall.NewLazyDLL("ole32.dll")
	shell32  = syscall.NewLazyDLL("shell32.dll")
	gdi32    = syscall.NewLazyDLL("gdi32.dll")

	pRegisterClassEx  = user32.NewProc("RegisterClassExW")
	pCreateWindowEx   = user32.NewProc("CreateWindowExW")
	pDefWindowProc    = user32.NewProc("DefWindowProcW")
	pGetMessage       = user32.NewProc("GetMessageW")
	pTranslateMessage = user32.NewProc("TranslateMessage")
	pDispatchMessage  = user32.NewProc("DispatchMessageW")
	pPostQuitMessage  = user32.NewProc("PostQuitMessage")
	pShowWindow       = user32.NewProc("ShowWindow")
	pDestroyWindow    = user32.NewProc("DestroyWindow")
	pGetClientRect    = user32.NewProc("GetClientRect")
	pGetWindowRect    = user32.NewProc("GetWindowRect")
	pSetWindowText    = user32.NewProc("SetWindowTextW")
	pLoadCursor       = user32.NewProc("LoadCursorW")
	pGetSystemMetrics = user32.NewProc("GetSystemMetrics")
	pSetForeground    = user32.NewProc("SetForegroundWindow")
	pIsZoomed         = user32.NewProc("IsZoomed")
	pIsIconic         = user32.NewProc("IsIconic")
	pFindWindow       = user32.NewProc("FindWindowW")
	pSendMessage      = user32.NewProc("SendMessageW")
	pSetWindowPos     = user32.NewProc("SetWindowPos")
	pPostMessage      = user32.NewProc("PostMessageW")
	pSetDpiCtx        = user32.NewProc("SetProcessDpiAwarenessContext")
	pSetDpiAware      = user32.NewProc("SetProcessDPIAware")
	pGetDpiForSystem  = user32.NewProc("GetDpiForSystem")
	pGetModuleHandle  = kernel32.NewProc("GetModuleHandleW")
	pCoInitializeEx   = ole32.NewProc("CoInitializeEx")
	pExtractIcon      = shell32.NewProc("ExtractIconW")
	pCreateSolidBrush = gdi32.NewProc("CreateSolidBrush")
)

const (
	wmDestroy      = 0x0002
	wmSize         = 0x0005
	wmSetFocus     = 0x0007
	wmClose        = 0x0010
	wmDpiChanged   = 0x02E0
	wmGetMinMax    = 0x0024
	wmSetIcon      = 0x0080
	wsOverlapped   = 0x00CF0000
	swShow         = 5
	swMinNoActive  = 7
	swMaximize     = 3
	swRestore      = 9
	shellClassName = "TonadaWindow"
)

func u16(s string) *uint16 { p, _ := syscall.UTF16PtrFromString(s); return p }

// ---- tiny COM layer: just enough to host WebView2 ----

//go:uintptrescapes
func vcall(obj uintptr, idx int, args ...uintptr) uintptr {
	vt := *(*uintptr)(unsafe.Pointer(obj))
	fn := *(*uintptr)(unsafe.Pointer(vt + uintptr(idx)*unsafe.Sizeof(uintptr(0))))
	r, _, _ := syscall.SyscallN(fn, append([]uintptr{obj}, args...)...)
	return r
}

type comObj struct {
	vtbl   uintptr // must stay the first field: this is what native code sees as the interface pointer
	invoke func(hr, result uintptr) uintptr
}

var (
	comVtbl [4]uintptr
	comObjs = map[uintptr]*comObj{}
)

func initCom() {
	qi := syscall.NewCallback(func(this, riid, ppv uintptr) uintptr {
		if ppv != 0 {
			*(*uintptr)(unsafe.Pointer(ppv)) = this
		}
		return 0
	})
	ref := syscall.NewCallback(func(this uintptr) uintptr { return 2 })
	inv := syscall.NewCallback(func(this, hr, res uintptr) uintptr {
		if o := comObjs[this]; o != nil {
			return o.invoke(hr, res)
		}
		return 0
	})
	comVtbl = [4]uintptr{qi, ref, ref, inv}
}

// newHandler creates a COM "completed handler" whose Invoke(hr, result) runs fn.
func newHandler(fn func(hr, result uintptr) uintptr) uintptr {
	o := &comObj{vtbl: uintptr(unsafe.Pointer(&comVtbl[0])), invoke: fn}
	key := uintptr(unsafe.Pointer(o))
	comObjs[key] = o // keeps it alive for the lifetime of the process
	return key
}

// ---- the window ----

type shellState struct {
	hwnd, ctrl, view uintptr
	dataDir          string
	exit             int
	closing          bool
}

var sh shellState

type savedPlace struct {
	X, Y, W, H int32
	Max        bool
}

func placeFile(dataDir string) string { return filepath.Join(dataDir, "window.json") }

func loadPlace(dataDir string) (savedPlace, bool) {
	var p savedPlace
	b, err := os.ReadFile(placeFile(dataDir))
	if err != nil || json.Unmarshal(b, &p) != nil || p.W < 300 || p.H < 200 {
		return p, false
	}
	// keep it on a visible part of the (virtual) desktop
	vx, vy := int32(sysMetric(76)), int32(sysMetric(77))
	vw, vh := int32(sysMetric(78)), int32(sysMetric(79))
	if vw > 0 && (p.X+p.W < vx+80 || p.X > vx+vw-80 || p.Y < vy-10 || p.Y > vy+vh-60) {
		return p, false
	}
	return p, true
}

func sysMetric(i int) int { r, _, _ := pGetSystemMetrics.Call(uintptr(i)); return int(int32(r)) }

func savePlace() {
	if sh.hwnd == 0 {
		return
	}
	zoomed, _, _ := pIsZoomed.Call(sh.hwnd)
	iconic, _, _ := pIsIconic.Call(sh.hwnd)
	old, _ := loadPlace(sh.dataDir)
	p := old
	if iconic == 0 && zoomed == 0 {
		var r winRect
		pGetWindowRect.Call(sh.hwnd, uintptr(unsafe.Pointer(&r)))
		p = savedPlace{X: r.Left, Y: r.Top, W: r.Right - r.Left, H: r.Bottom - r.Top}
	}
	p.Max = zoomed != 0
	if p.W < 300 {
		return
	}
	b, _ := json.Marshal(p)
	os.WriteFile(placeFile(sh.dataDir), b, 0o644)
}

func resizeView() {
	if sh.ctrl == 0 {
		return
	}
	rc := new(winRect)
	pGetClientRect.Call(sh.hwnd, uintptr(unsafe.Pointer(rc)))
	putBounds(sh.ctrl, rc)
}

func wndProc(hwnd, msg, wp, lp uintptr) uintptr {
	switch msg {
	case wmSize:
		resizeView()
		return 0
	case wmSetFocus:
		if sh.ctrl != 0 {
			vcall(sh.ctrl, 12, 0) // MoveFocus(PROGRAMMATIC)
		}
		return 0
	case wmDpiChanged:
		// lParam: suggested new window rectangle for the new monitor scale
		r := (*winRect)(unsafe.Pointer(lp))
		pSetWindowPos.Call(hwnd, 0, uintptr(r.Left), uintptr(r.Top), uintptr(r.Right-r.Left), uintptr(r.Bottom-r.Top), 0x0014) // NOZORDER|NOACTIVATE
		return 0
	case wmGetMinMax:
		// minimum track size 420x300 (ptMinTrackSize is the 4th POINT of MINMAXINFO)
		*(*int32)(unsafe.Pointer(lp + 24)) = 420
		*(*int32)(unsafe.Pointer(lp + 28)) = 300
		return 0
	case wmClose:
		savePlace()
		sh.closing = true
		if sh.ctrl != 0 {
			vcall(sh.ctrl, 24) // Close
			sh.ctrl = 0
		}
		pDestroyWindow.Call(hwnd)
		return 0
	case wmDestroy:
		pPostQuitMessage.Call(0)
		return 0
	}
	r, _, _ := pDefWindowProc.Call(hwnd, msg, wp, lp)
	return r
}

func fail(code int, why string) {
	logf("native window: %s", why)
	sh.exit = code
	if sh.hwnd != 0 {
		sh.closing = true
		pDestroyWindow.Call(sh.hwnd)
	} else {
		pPostQuitMessage.Call(0)
	}
}

func setDPIAware() {
	if pSetDpiCtx.Find() == nil {
		neg4 := ^uintptr(3) // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 (-4)
		if r, _, _ := pSetDpiCtx.Call(neg4); r != 0 {
			return
		}
	}
	if pSetDpiAware.Find() == nil {
		pSetDpiAware.Call()
	}
}

func systemScale() float64 {
	if pGetDpiForSystem.Find() == nil {
		if d, _, _ := pGetDpiForSystem.Call(); d >= 96 {
			return float64(d) / 96
		}
	}
	return 1
}

// focusNativeWindow brings an already open Tonada window to the front.
func focusNativeWindow() bool {
	h, _, _ := pFindWindow.Call(uintptr(unsafe.Pointer(u16(shellClassName))), 0)
	if h == 0 {
		return false
	}
	if ic, _, _ := pIsIconic.Call(h); ic != 0 {
		pShowWindow.Call(h, swRestore)
	}
	pSetForeground.Call(h)
	return true
}

func shellArgs() string {
	args := []string{"--autoplay-policy=no-user-gesture-required",
		"--disable-features=CalculateNativeWinOcclusion,Translate,msSmartScreenProtection",
		"--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"}
	if lowEnd() {
		args = append(args, "--enable-low-end-device-mode", "--disable-background-networking", "--disable-component-update",
			"--disk-cache-size=33554432", "--media-cache-size=16777216")
	}
	return strings.Join(args, " ")
}

// pollTitle mirrors the page title (the playing song) into the window caption.
func pollTitle(base, token string) {
	cl := http.Client{Timeout: 3 * time.Second}
	last := ""
	fails := 0
	for !sh.closing {
		time.Sleep(2 * time.Second)
		req, _ := http.NewRequest("GET", base+"/api/title", nil)
		req.Header.Set("X-Tonada-Token", token)
		resp, err := cl.Do(req)
		if err != nil {
			if fails++; fails >= 4 && sh.hwnd != 0 { // the engine is gone: do not leave a dead window behind
				engineGone(base)
				return
			}
			continue
		}
		fails = 0
		var v struct{ T string }
		json.NewDecoder(resp.Body).Decode(&v)
		resp.Body.Close()
		if v.T != "" && v.T != last && sh.hwnd != 0 {
			last = v.T
			pSetWindowText.Call(sh.hwnd, uintptr(unsafe.Pointer(u16(v.T))))
		}
	}
}

// runShellWindow is the whole child process: window + WebView2 + message loop. Returns the process exit code.
func runShellWindow(pageURL, dataDir string, background bool) (code int) {
	runtime.LockOSThread()
	initLog(dataDir)
	defer func() {
		if r := recover(); r != nil {
			logf("native window panic: %v", r)
			code = shellCrashed
		}
	}()
	sh = shellState{dataDir: dataDir}
	loader := findLoader(dataDir)
	if loader == "" {
		logf("native window: no WebView2 loader")
		return shellNoNative
	}
	dll, err := syscall.LoadDLL(loader)
	if err != nil {
		logf("native window: cannot load the loader: %v", err)
		return shellNoNative
	}
	createEnv, err := dll.FindProc("CreateCoreWebView2EnvironmentWithOptions")
	if err != nil {
		logf("native window: loader without CreateCoreWebView2EnvironmentWithOptions: %v", err)
		return shellNoNative
	}
	setDPIAware()
	pCoInitializeEx.Call(0, 2) // COINIT_APARTMENTTHREADED
	initCom()

	hInst, _, _ := pGetModuleHandle.Call(0)
	exe, _ := os.Executable()
	icon, _, _ := pExtractIcon.Call(hInst, uintptr(unsafe.Pointer(u16(exe))), 0)
	if icon == 1 {
		icon = 0
	}
	cur, _, _ := pLoadCursor.Call(0, 32512) // IDC_ARROW
	bg, _, _ := pCreateSolidBrush.Call(0x00181311)
	wc := wndClassEx{Instance: hInst, Icon: icon, IconSm: icon, Cursor: cur, Background: bg, ClassName: u16(shellClassName), WndProc: syscall.NewCallback(wndProc)}
	wc.Size = uint32(unsafe.Sizeof(wc))
	if r, _, e := pRegisterClassEx.Call(uintptr(unsafe.Pointer(&wc))); r == 0 {
		logf("native window: RegisterClassEx: %v", e)
		return shellNoNative
	}

	sc := systemScale()
	var x, y int32
	w, hgt := int32(1240*sc), int32(780*sc)
	maxed := false
	if p, ok := loadPlace(dataDir); ok {
		x, y, w, hgt, maxed = p.X, p.Y, p.W, p.H, p.Max
	} else {
		// centre on the primary screen
		sw, shh := int32(sysMetric(0)), int32(sysMetric(1))
		if w > sw-40 {
			w = sw - 40
		}
		if hgt > shh-80 {
			hgt = shh - 80
		}
		x, y = (sw-w)/2, (shh-hgt)/2-20
	}
	hw, _, e := pCreateWindowEx.Call(0, uintptr(unsafe.Pointer(u16(shellClassName))), uintptr(unsafe.Pointer(u16("Tonada"))), wsOverlapped,
		uintptr(x), uintptr(y), uintptr(w), uintptr(hgt), 0, 0, hInst, 0)
	if hw == 0 {
		logf("native window: CreateWindowEx: %v", e)
		return shellNoNative
	}
	sh.hwnd = hw
	if icon != 0 {
		pSendMessage.Call(hw, wmSetIcon, 1, icon)
		pSendMessage.Call(hw, wmSetIcon, 0, icon)
	}
	switch {
	case background:
		pShowWindow.Call(hw, swMinNoActive)
	case maxed:
		pShowWindow.Call(hw, swMaximize)
	default:
		pShowWindow.Call(hw, swShow)
	}

	os.Setenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", shellArgs())
	userData := filepath.Join(dataDir, "webview")
	os.MkdirAll(userData, 0o755)

	ctrlDone := newHandler(func(hr, ctrl uintptr) uintptr {
		if hr != 0 || ctrl == 0 {
			fail(shellNoNative, "controller creation failed")
			return 0
		}
		sh.ctrl = ctrl
		vcall(ctrl, 1) // AddRef
		out := new(uintptr)
		vcall(ctrl, 25, uintptr(unsafe.Pointer(out))) // get_CoreWebView2
		view := *out
		sh.view = view
		if view != 0 {
			sout := new(uintptr)
			if vcall(view, 3, uintptr(unsafe.Pointer(sout))) == 0 && *sout != 0 { // get_Settings
				vcall(*sout, 10, 0) // put_IsStatusBarEnabled(FALSE)
			}
		}
		resizeView()
		vcall(ctrl, 4, 1) // put_IsVisible(TRUE)
		if view != 0 {
			vcall(view, 5, uintptr(unsafe.Pointer(u16(pageURL)))) // Navigate
		}
		if !background {
			vcall(ctrl, 12, 0) // MoveFocus
		}
		return 0
	})
	envDone := newHandler(func(hr, env uintptr) uintptr {
		if hr != 0 || env == 0 {
			fail(shellNoNative, "WebView2 runtime not available (HRESULT "+hexU(hr)+")")
			return 0
		}
		vcall(env, 1)                                      // AddRef
		if r := vcall(env, 3, sh.hwnd, ctrlDone); r != 0 { // CreateCoreWebView2Controller
			fail(shellNoNative, "CreateCoreWebView2Controller failed (HRESULT "+hexU(r)+")")
		}
		return 0
	})
	if r, _, _ := createEnv.Call(0, uintptr(unsafe.Pointer(u16(userData))), 0, envDone); r != 0 {
		logf("native window: CreateCoreWebView2EnvironmentWithOptions failed (HRESULT %s)", hexU(r))
		pDestroyWindow.Call(hw)
		return shellNoNative
	}
	if u, err := url.Parse(pageURL); err == nil {
		go pollTitle(u.Scheme+"://"+u.Host, u.Query().Get("k"))
	}
	// a window that never gets its page must not stay forever as an empty frame
	go func() {
		time.Sleep(45 * time.Second)
		if sh.view == 0 && !sh.closing {
			logf("native window: WebView2 did not start in 45 s")
			os.Exit(shellNoNative)
		}
	}()

	var m winMsg
	for {
		r, _, _ := pGetMessage.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(r) <= 0 {
			break
		}
		pTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		pDispatchMessage.Call(uintptr(unsafe.Pointer(&m)))
	}
	return sh.exit
}

func hexU(v uintptr) string {
	const d = "0123456789abcdef"
	b := make([]byte, 0, 10)
	for i := 28; i >= 0; i -= 4 {
		b = append(b, d[(v>>uint(i))&0xf])
	}
	return "0x" + string(b)
}

// engineGone: the engine stopped answering. If it quit on purpose (Exit, sleep timer, idle close...) the window just closes.
// If it died by itself (crash, killed) Tonada is started again, so the person gets a working window instead of a dead one.
func engineGone(base string) {
	flag := filepath.Join(sh.dataDir, "quit.flag")
	if st, err := os.Stat(flag); err == nil && time.Since(st.ModTime()) < 10*time.Minute {
		logf("native window: engine quit on purpose, closing")
	} else {
		stamp := filepath.Join(sh.dataDir, "restart.stamp")
		if st, err := os.Stat(stamp); err == nil && time.Since(st.ModTime()) < 2*time.Minute {
			logf("native window: engine died again right after a restart, not restarting")
		} else if exe, err := os.Executable(); err == nil {
			os.WriteFile(stamp, []byte(time.Now().String()), 0o644)
			logf("native window: engine died (%s unreachable), starting Tonada again", base)
			cmd := exec.Command(exe, "--data", sh.dataDir)
			cmd.Start()
		}
	}
	pPostMessage.Call(sh.hwnd, wmClose, 0, 0)
}
