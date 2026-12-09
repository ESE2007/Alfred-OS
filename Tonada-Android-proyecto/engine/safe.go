package main

import (
	"fmt"
	"runtime/debug"
)

// safeGo runs fn in a goroutine that can never take the whole program down: a panic is logged and swallowed.
func safeGo(name string, fn func()) {
	go func() {
		defer func() {
			if e := recover(); e != nil {
				logf("PANIC in %s: %v\n%s", name, e, debug.Stack())
			}
		}()
		fn()
	}()
}

// readMetaSafe is ReadMeta for a file whose tags may be corrupt: a panic in the tag parsers means "unreadable file".
func readMetaSafe(path string) (m *Meta, err error) {
	defer func() {
		if e := recover(); e != nil {
			logf("PANIC reading tags of %s: %v\n%s", path, e, debug.Stack())
			err = fmt.Errorf("unreadable tags: %v", e)
		}
	}()
	return ReadMeta(path)
}
