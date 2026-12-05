@echo off
rem Plain ASCII only: cmd.exe misreads UTF-8 comments on a Chinese code page.
rem
rem Add this as a custom local agent in DS Bot:
rem   Name:    WorkBuddy GUI
rem   Command: C:\Enter\dsh-plugins\agent-gui-team\bin\workbuddy-gui.cmd
rem   Args:    (empty)
rem
rem DS Bot starts agents with a clean environment, so PATH may not contain
rem node: use the absolute path, fall back to plain "node".
setlocal
set "NODE_EXE=C:\Program Files\nodejs\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node"
"%NODE_EXE%" "%~dp0workbuddy-acp.mjs" %*
