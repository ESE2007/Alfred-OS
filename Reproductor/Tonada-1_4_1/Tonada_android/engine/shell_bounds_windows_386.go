package main

// putBounds: on x86 the RECT is passed by value (four 32-bit words on the stack).
func putBounds(ctrl uintptr, rc *winRect) {
	vcall(ctrl, 6, uintptr(rc.Left), uintptr(rc.Top), uintptr(rc.Right), uintptr(rc.Bottom))
}
