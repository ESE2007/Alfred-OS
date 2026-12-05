@echo off
rem Rebuilds the Tonada engine for Android (needs Go 1.21+).
cd /d "%~dp0"
set CGO_ENABLED=0
set GOOS=linux
set OUT=..\app\src\main\jniLibs
set GOARCH=arm64& set GOARM=& go build -trimpath -ldflags "-s -w" -o "%OUT%\arm64-v8a\libtonada.so" . || exit /b 1
set GOARCH=arm& set GOARM=7& go build -trimpath -ldflags "-s -w" -o "%OUT%\armeabi-v7a\libtonada.so" . || exit /b 1
set GOARCH=amd64& set GOARM=& go build -trimpath -ldflags "-s -w" -o "%OUT%\x86_64\libtonada.so" . || exit /b 1
set GOARCH=386& go build -trimpath -ldflags "-s -w" -o "%OUT%\x86\libtonada.so" . || exit /b 1
echo listo
