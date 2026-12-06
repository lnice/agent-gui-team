@echo off
rem Plain ASCII only: cmd.exe misreads UTF-8 comments on a Chinese code page.
rem
rem ACP entry shared by every GUI registered as a DS Bot local agent:
rem   Command: C:\Enter\dsh-plugins\agent-gui-team\bin\agent-gui.cmd
rem   Args:    --gui <id>    (workbuddy / workbuddy-ai / trae / trae-intl /
rem            qoder / zcode / miaoshou / stepcode / qwenwork / loomy / raccoon)
rem
rem DS Bot starts agents with a clean environment, so PATH may not contain
rem node: use the absolute path, fall back to plain "node".
setlocal
set "NODE_EXE=C:\Program Files\nodejs\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node"
"%NODE_EXE%" "%~dp0workbuddy-acp.mjs" %*
