#!/bin/sh
# Rebuilds the Tonada engine for Android (needs Go 1.21+). The result goes where Gradle packages it.
set -e
cd "$(dirname "$0")"
OUT=../app/src/main/jniLibs
b() { GOOS=linux CGO_ENABLED=0 GOARCH=$1 GOARM=$3 go build -trimpath -ldflags "-s -w" -o "$OUT/$2/libtonada.so" . ; echo "ok $2"; }
mkdir -p $OUT/arm64-v8a $OUT/armeabi-v7a $OUT/x86_64 $OUT/x86
b arm64 arm64-v8a ""
b arm armeabi-v7a 7
b amd64 x86_64 ""
b 386 x86 ""
