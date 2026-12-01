@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto missing
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)"
if errorlevel 1 goto missing
node start.mjs --open
if errorlevel 1 pause
exit /b
:missing
echo EloRank requires Node.js 22.18 or newer. Install Node.js and open this file again.
pause
