//go:build !windows

package main

func runShellWindow(url, dataDir string, background bool) int { return shellNoNative }

func focusNativeWindow() bool { return false }
