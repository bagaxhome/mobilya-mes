@echo off
chcp 65001 >nul
title Mobilya MES - GUNLUK LINK
cd /d "%~dp0"
if not exist "node_modules\express" (
  echo Ilk calistirma: gerekli parcalar indiriliyor, 1-2 dakika surebilir...
  call npm install --no-audit --no-fund
)
echo Program baslatiliyor...
start "Mobilya MES - KAPATMAYIN" cmd /k npm start
timeout /t 5 /nobreak >nul
echo.
echo  =============================================================
echo   Birazdan asagida https://....trycloudflare.com linki cikacak.
echo   O link BUGUNUN LINKIDIR. Fareyle secip SAG TIK ile kopyalayin.
echo   Bu pencereyi ve diger pencereyi KAPATMAYIN.
echo  =============================================================
echo.
npx -y cloudflared tunnel --url http://localhost:3000 2>&1 | findstr /i /c:".trycloudflare.com" /c:"ERR"
pause
