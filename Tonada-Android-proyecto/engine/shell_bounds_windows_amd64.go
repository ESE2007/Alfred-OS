package main

import "unsafe"

// putBounds: a 16-byte RECT is passed by reference on x64.
func putBounds(ctrl uintptr, rc *winRect) { vcall(ctrl, 6, uintptr(unsafe.Pointer(rc))) }
