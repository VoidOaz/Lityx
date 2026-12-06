@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
if defined LITYX_NODE_BIN (
  set "ELECTRON_RUN_AS_NODE=1"
  "%LITYX_NODE_BIN%" "%SCRIPT_DIR%..\cli\lityx-cli.js" lityx %*
  exit /b %ERRORLEVEL%
)
where node >nul 2>nul
if %ERRORLEVEL%==0 (
  node "%SCRIPT_DIR%..\cli\lityx-cli.js" lityx %*
  exit /b %ERRORLEVEL%
)
echo error: Lityx host runtime not found. Reopen VS Code terminal or install Node.js.
exit /b 1
